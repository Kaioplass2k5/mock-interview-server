const express = require('express');
const mongoose = require('mongoose');
const Campaign = require('../models/Campaign');
const InterviewBooking = require('../models/InterviewBooking');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

/**
 * POST /api/bookings
 * Candidate books an HR interview slot on a campaign.
 * Auto-generates a free Jitsi Meet room link (or uses the company's custom Google Meet link).
 */
router.post('/', requireAuth, async (req, res) => {
  try {
    if (req.user.role === 'recruiter') {
      return res.status(403).json({
        success: false,
        message:
          'Tài khoản Doanh nghiệp không thể đặt lịch phỏng vấn ứng tuyển. Vui lòng dùng tài khoản Cá nhân (Personal).',
      });
    }

    const { campaignId, slotId, cvText, cvFileName, note } = req.body || {};

    if (!campaignId || !mongoose.Types.ObjectId.isValid(campaignId)) {
      return res.status(400).json({ success: false, message: 'Invalid campaignId.' });
    }
    if (typeof slotId !== 'string' || !slotId.trim()) {
      return res.status(400).json({ success: false, message: 'Vui lòng chọn khung giờ phỏng vấn.' });
    }

    const campaign = await Campaign.findById(campaignId);
    if (!campaign || campaign.status !== 'active') {
      return res.status(404).json({
        success: false,
        message: 'Chiến dịch tuyển dụng không tồn tại hoặc đã đóng.',
      });
    }

    if (campaign.allowHrBooking === false) {
      return res.status(400).json({
        success: false,
        message: 'Vị trí này hiện không mở đặt lịch phỏng vấn với HR.',
      });
    }

    const targetSlot = (campaign.availableSlots || []).find((s) => s.slotId === slotId.trim());
    if (!targetSlot) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy khung giờ này.',
      });
    }
    if (targetSlot.isBooked) {
      return res.status(409).json({
        success: false,
        message: 'Khung giờ này đã có ứng viên khác đặt. Vui lòng chọn khung giờ khác.',
      });
    }

    const bookingId = new mongoose.Types.ObjectId();
    const customUrl = typeof campaign.hrMeetingUrl === 'string' ? campaign.hrMeetingUrl.trim() : '';
    const meetingUrl =
      customUrl.startsWith('http://') || customUrl.startsWith('https://')
        ? customUrl
        : `https://meet.jit.si/MockInterviewAI-${String(bookingId)}`;

    targetSlot.isBooked = true;
    await campaign.save();

    const booking = await InterviewBooking.create({
      _id: bookingId,
      campaignId: campaign._id,
      recruiterId: campaign.recruiterId,
      candidateId: req.user._id,
      candidateName: req.user.displayName || req.user.username,
      candidateEmail: req.user.email || '',
      companyName: campaign.companyName,
      jobTitle: campaign.title,
      slotId: targetSlot.slotId,
      slotLabel: targetSlot.label,
      scheduledAt: targetSlot.startTime,
      cvText: typeof cvText === 'string' ? cvText.slice(0, 12000) : '',
      cvFileName: typeof cvFileName === 'string' ? cvFileName : '',
      note: typeof note === 'string' ? note.trim() : '',
      meetingUrl,
      status: 'scheduled',
    });

    return res.status(201).json({
      success: true,
      booking: booking.toJSON(),
    });
  } catch (error) {
    console.error('[Create Booking Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi đặt lịch phỏng vấn HR.',
    });
  }
});

/**
 * GET /api/bookings/mine
 * Candidate fetches their scheduled HR interviews.
 */
router.get('/mine', requireAuth, async (req, res) => {
  try {
    const bookings = await InterviewBooking.find({ candidateId: req.user._id })
      .sort({ scheduledAt: 1 })
      .lean();

    return res.status(200).json({
      success: true,
      count: bookings.length,
      bookings,
    });
  } catch (error) {
    console.error('[Get Candidate Bookings Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải lịch phỏng vấn HR.',
    });
  }
});

/**
 * GET /api/bookings/recruiter
 * Recruiter/Admin fetches all HR bookings for their campaigns.
 */
router.get('/recruiter', requireAuth, requireRole('recruiter', 'admin'), async (req, res) => {
  try {
    const filter = req.user.role === 'admin' ? {} : { recruiterId: req.user._id };
    const bookings = await InterviewBooking.find(filter).sort({ scheduledAt: 1 }).lean();

    return res.status(200).json({
      success: true,
      count: bookings.length,
      bookings,
    });
  } catch (error) {
    console.error('[Get Recruiter Bookings Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải danh sách lịch phỏng vấn HR.',
    });
  }
});

/**
 * PATCH /api/bookings/:id/status
 * Update booking status (scheduled | completed | cancelled) or meetingUrl.
 */
router.patch('/:id/status', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { status, meetingUrl } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid booking ID.' });
    }

    const booking = await InterviewBooking.findById(id);
    if (!booking) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy lịch phỏng vấn.' });
    }

    const isOwner =
      String(booking.candidateId) === String(req.user._id) ||
      String(booking.recruiterId) === String(req.user._id) ||
      req.user.role === 'admin';
    if (!isOwner) {
      return res.status(403).json({ success: false, message: 'Bạn không có quyền cập nhật lịch này.' });
    }

    if (status && ['scheduled', 'completed', 'cancelled'].includes(status)) {
      const prevStatus = booking.status;
      booking.status = status;

      // Release slot if cancelled
      if (prevStatus !== 'cancelled' && status === 'cancelled') {
        await Campaign.updateOne(
          { _id: booking.campaignId, 'availableSlots.slotId': booking.slotId },
          { $set: { 'availableSlots.$.isBooked': false } }
        );
      }
    }

    if (
      typeof meetingUrl === 'string' &&
      (meetingUrl.startsWith('http://') || meetingUrl.startsWith('https://')) &&
      (String(booking.recruiterId) === String(req.user._id) || req.user.role === 'admin')
    ) {
      booking.meetingUrl = meetingUrl.trim();
    }

    await booking.save();

    return res.status(200).json({
      success: true,
      booking: booking.toJSON(),
    });
  } catch (error) {
    console.error('[Update Booking Status Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi cập nhật lịch phỏng vấn.',
    });
  }
});

module.exports = router;
