const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/User');
const { requireAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

router.use(requireAuth, requireRole('admin'));

/**
 * GET /api/admin/business-requests
 * List business upgrade requests (optionally filtered by ?status=pending|approved|rejected).
 */
router.get('/business-requests', async (req, res) => {
  try {
    const { status } = req.query;
    const filter =
      status && ['pending', 'approved', 'rejected'].includes(String(status))
        ? { businessStatus: String(status) }
        : { businessStatus: { $in: ['pending', 'approved', 'rejected'] } };

    const users = await User.find(filter)
      .sort({ updatedAt: -1 })
      .select('username displayName email role businessStatus companyProfile createdAt updatedAt')
      .lean();

    // Put pending requests first
    const order = { pending: 0, approved: 1, rejected: 2 };
    users.sort((a, b) => (order[a.businessStatus] ?? 9) - (order[b.businessStatus] ?? 9));

    return res.status(200).json({
      success: true,
      count: users.length,
      requests: users,
    });
  } catch (error) {
    console.error('[Admin Get Business Requests Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải danh sách yêu cầu Business.',
    });
  }
});

/**
 * PATCH /api/admin/business-requests/:userId
 * Approve or reject a Business upgrade request.
 */
router.patch('/business-requests/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const { action, reviewNote } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid userId format.',
      });
    }

    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({
        success: false,
        message: 'action phải là "approve" hoặc "reject".',
      });
    }

    const targetUser = await User.findById(userId);
    if (!targetUser) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy tài khoản.',
      });
    }

    if (action === 'approve') {
      targetUser.businessStatus = 'approved';
      if (targetUser.role !== 'admin') {
        targetUser.role = 'recruiter';
      }
    } else {
      targetUser.businessStatus = 'rejected';
      if (targetUser.role === 'recruiter') {
        targetUser.role = 'candidate';
      }
    }

    targetUser.companyProfile = {
      ...(targetUser.companyProfile ? targetUser.companyProfile.toObject() : {}),
      reviewedAt: new Date(),
      reviewNote: typeof reviewNote === 'string' ? reviewNote.trim() : '',
    };

    await targetUser.save();

    return res.status(200).json({
      success: true,
      message:
        action === 'approve'
          ? 'Đã duyệt tài khoản Business (Recruiter).'
          : 'Đã từ chối yêu cầu nâng cấp Business.',
      user: targetUser.toJSON(),
    });
  } catch (error) {
    console.error('[Admin Review Business Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi duyệt yêu cầu Business.',
    });
  }
});

module.exports = router;
