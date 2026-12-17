const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Campaign = require('../models/Campaign');
const CampaignSubmission = require('../models/CampaignSubmission');
const User = require('../models/User');
const { requireAuth, optionalAuth, requireRole } = require('../middleware/auth');

const router = express.Router();

const generateInviteCode = async () => {
  for (let i = 0; i < 8; i++) {
    const code = `CMP-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const exists = await Campaign.exists({ inviteCode: code });
    if (!exists) return code;
  }
  return `CMP-${Date.now().toString(36).toUpperCase().slice(-6)}`;
};

/**
 * GET /api/campaigns/public
 * Browse all active public company campaigns.
 */
router.get('/public', optionalAuth, async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const filter = { visibility: 'public', status: 'active' };
    if (q) {
      filter.$or = [
        { title: { $regex: q, $options: 'i' } },
        { companyName: { $regex: q, $options: 'i' } },
        { position: { $regex: q, $options: 'i' } },
      ];
    }

    const campaigns = await Campaign.find(filter).sort({ createdAt: -1 }).limit(50).lean();

    let submittedSet = new Set();
    if (req.user) {
      const subs = await CampaignSubmission.find({
        candidateId: req.user._id,
        campaignId: { $in: campaigns.map((c) => c._id) },
      })
        .select('campaignId')
        .lean();
      submittedSet = new Set(subs.map((s) => String(s.campaignId)));
    }

    const enriched = campaigns.map((c) => ({
      ...c,
      hasSubmitted: submittedSet.has(String(c._id)),
    }));

    return res.status(200).json({
      success: true,
      count: enriched.length,
      campaigns: enriched,
    });
  } catch (error) {
    console.error('[Get Public Campaigns Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải danh sách chiến dịch công khai.',
    });
  }
});

/**
 * GET /api/campaigns/mine
 * Recruiter/Admin lists their own created campaigns along with submission counts.
 */
router.get('/mine', requireAuth, requireRole('recruiter', 'admin'), async (req, res) => {
  try {
    const filter = req.user.role === 'admin' ? {} : { recruiterId: req.user._id };
    const campaigns = await Campaign.find(filter).sort({ createdAt: -1 }).lean();

    const campaignIds = campaigns.map((c) => c._id);
    const counts = await CampaignSubmission.aggregate([
      { $match: { campaignId: { $in: campaignIds } } },
      {
        $group: {
          _id: '$campaignId',
          submissionsCount: { $sum: 1 },
          avgScore: { $avg: '$overallScore' },
        },
      },
    ]);

    const countMap = new Map(counts.map((c) => [String(c._id), c]));

    const enriched = campaigns.map((c) => {
      const stat = countMap.get(String(c._id));
      return {
        ...c,
        submissionsCount: stat?.submissionsCount || 0,
        avgCandidateScore:
          typeof stat?.avgScore === 'number' ? Math.round(stat.avgScore * 10) / 10 : 0,
      };
    });

    return res.status(200).json({
      success: true,
      count: enriched.length,
      campaigns: enriched,
    });
  } catch (error) {
    console.error('[Get My Campaigns Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải chiến dịch của doanh nghiệp.',
    });
  }
});

/**
 * GET /api/campaigns/company/:recruiterId
 * Public Company Profile + active public campaigns.
 */
router.get('/company/:recruiterId', optionalAuth, async (req, res) => {
  try {
    const { recruiterId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(recruiterId)) {
      return res.status(400).json({ success: false, message: 'Invalid recruiterId.' });
    }

    const recruiter = await User.findById(recruiterId)
      .select('username displayName email role businessStatus companyProfile createdAt')
      .lean();

    if (!recruiter) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy doanh nghiệp.' });
    }

    const isOwner = req.user && String(req.user._id) === String(recruiter._id);
    const campaignFilter = isOwner
      ? { recruiterId }
      : { recruiterId, visibility: 'public', status: 'active' };

    const campaigns = await Campaign.find(campaignFilter).sort({ createdAt: -1 }).lean();

    return res.status(200).json({
      success: true,
      company: {
        recruiterId: String(recruiter._id),
        companyName: recruiter.companyProfile?.companyName || recruiter.displayName || recruiter.username,
        taxCodeOrDomain: recruiter.companyProfile?.taxCodeOrDomain || '',
        description: recruiter.companyProfile?.description || '',
        logoUrl: recruiter.companyProfile?.logoUrl || '',
        website: recruiter.companyProfile?.website || '',
        verified: recruiter.businessStatus === 'approved',
      },
      campaigns,
    });
  } catch (error) {
    console.error('[Get Company Profile Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải hồ sơ công ty.',
    });
  }
});

/**
 * GET /api/campaigns/invite/:code
 * Find a campaign by unique Invite Code (works for both private and public campaigns).
 */
router.get('/invite/:code', optionalAuth, async (req, res) => {
  try {
    const code = String(req.params.code || '').trim().toUpperCase();
    if (!code) {
      return res.status(400).json({ success: false, message: 'Vui lòng nhập mã mời.' });
    }

    const campaign = await Campaign.findOne({ inviteCode: code }).lean();
    if (!campaign) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy chiến dịch với mã mời này.',
      });
    }

    if (campaign.status !== 'active') {
      return res.status(410).json({
        success: false,
        message: 'Chiến dịch tuyển dụng này đã đóng.',
      });
    }

    let hasSubmitted = false;
    if (req.user) {
      hasSubmitted = Boolean(
        await CampaignSubmission.exists({
          campaignId: campaign._id,
          candidateId: req.user._id,
        })
      );
    }

    return res.status(200).json({
      success: true,
      campaign: { ...campaign, hasSubmitted },
    });
  } catch (error) {
    console.error('[Lookup Invite Code Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tra cứu mã mời.',
    });
  }
});

/**
 * POST /api/campaigns
 * Recruiter/Admin creates a new Company AI Interview Campaign.
 */
router.post('/', requireAuth, requireRole('recruiter', 'admin'), async (req, res) => {
  try {
    const {
      title,
      position,
      level,
      jdText,
      roundsCount,
      timeLimitMinutes,
      mandatoryQuestions,
      aiPersona,
      language,
      rubric,
      visibility,
      allowAiInterview,
      allowHrBooking,
      hrMeetingUrl,
      availableSlots,
    } = req.body || {};

    if (typeof title !== 'string' || title.trim().length < 3) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập tên chiến dịch / vị trí tuyển dụng (tối thiểu 3 ký tự).',
      });
    }

    if (typeof jdText !== 'string' || jdText.trim().length < 20) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập Mô tả công việc (JD) tối thiểu 20 ký tự.',
      });
    }

    const normalizedRubric =
      Array.isArray(rubric) && rubric.length > 0
        ? rubric
            .filter((r) => r && typeof r.name === 'string' && r.name.trim())
            .map((r) => ({
              name: r.name.trim(),
              weight: Math.max(1, Math.min(100, Math.round(Number(r.weight) || 0))),
            }))
        : [
            { name: 'Chuyên môn kỹ thuật', weight: 40 },
            { name: 'Giải quyết vấn đề', weight: 30 },
            { name: 'Giao tiếp & Văn hóa', weight: 30 },
          ];

    const totalWeight = normalizedRubric.reduce((sum, r) => sum + r.weight, 0);
    if (totalWeight !== 100) {
      return res.status(400).json({
        success: false,
        message: `Tổng trọng số Rubric phải bằng 100% (hiện tại: ${totalWeight}%).`,
      });
    }

    const inviteCode = await generateInviteCode();
    const companyName =
      req.user.companyProfile?.companyName || req.user.displayName || req.user.username;
    const companyLogo = req.user.companyProfile?.logoUrl || '';

    const normalizedSlots = Array.isArray(availableSlots)
      ? availableSlots
          .filter((s) => s && s.startTime && s.label)
          .map((s, i) => ({
            slotId: String(s.slotId || `slot_${Date.now()}_${i}`),
            label: String(s.label).trim(),
            startTime: new Date(s.startTime),
            isBooked: false,
          }))
      : [];

    const campaign = await Campaign.create({
      recruiterId: req.user._id,
      companyName,
      companyLogo,
      title: title.trim(),
      position: typeof position === 'string' && position.trim() ? position.trim() : 'Fullstack',
      level: typeof level === 'string' && level.trim() ? level.trim() : 'Junior',
      jdText: jdText.trim(),
      roundsCount: Math.max(1, Math.min(3, Number(roundsCount) || 2)),
      timeLimitMinutes: Math.max(5, Math.min(90, Number(timeLimitMinutes) || 20)),
      mandatoryQuestions: Array.isArray(mandatoryQuestions)
        ? mandatoryQuestions.map((q) => String(q).trim()).filter(Boolean)
        : [],
      aiPersona: aiPersona === 'friendly_hr' ? 'friendly_hr' : 'strict_lead',
      language: language === 'en' ? 'en' : 'vi',
      rubric: normalizedRubric,
      visibility: visibility === 'private' ? 'private' : 'public',
      inviteCode,
      status: 'active',
      allowAiInterview: allowAiInterview !== false,
      allowHrBooking: allowHrBooking !== false,
      hrMeetingUrl: typeof hrMeetingUrl === 'string' ? hrMeetingUrl.trim() : '',
      availableSlots: normalizedSlots,
    });

    return res.status(201).json({
      success: true,
      campaign: campaign.toJSON(),
    });
  } catch (error) {
    console.error('[Create Campaign Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tạo chiến dịch tuyển dụng.',
    });
  }
});

/**
 * GET /api/campaigns/submissions/mine
 * Candidate fetches their own Company Campaign submissions & official review statuses (pending/passed/rejected).
 */
router.get('/submissions/mine', requireAuth, async (req, res) => {
  try {
    const subs = await CampaignSubmission.find({ candidateId: req.user._id })
      .populate('campaignId', 'title companyName position level')
      .sort({ updatedAt: -1 })
      .lean();

    const formatted = subs.map((s) => {
      const camp = s.campaignId && typeof s.campaignId === 'object' ? s.campaignId : {};
      return {
        _id: String(s._id),
        campaignId: String(camp._id || s.campaignId || ''),
        campaignTitle: camp.title || 'Chiến dịch tuyển dụng',
        companyName: camp.companyName || 'Doanh nghiệp',
        position: camp.position || '',
        level: camp.level || '',
        reviewStatus: s.reviewStatus || 'pending',
        recruiterNote: s.recruiterNote || '',
        proctoringWarnings: s.proctoringWarnings || 0,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      };
    });

    return res.status(200).json({
      success: true,
      count: formatted.length,
      submissions: formatted,
    });
  } catch (error) {
    console.error('[Get My Submissions Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải lịch sử ứng tuyển doanh nghiệp.',
    });
  }
});

/**
 * GET /api/campaigns/:id
 * Get single campaign details + whether current candidate already submitted.
 */
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid campaign ID.' });
    }

    const campaign = await Campaign.findById(id).lean();
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy chiến dịch.' });
    }

    let hasSubmitted = false;
    if (req.user) {
      hasSubmitted = Boolean(
        await CampaignSubmission.exists({
          campaignId: campaign._id,
          candidateId: req.user._id,
        })
      );
    }

    return res.status(200).json({
      success: true,
      campaign: { ...campaign, hasSubmitted },
    });
  } catch (error) {
    console.error('[Get Campaign Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải thông tin chiến dịch.',
    });
  }
});

/**
 * PATCH /api/campaigns/:id/status
 * Toggle campaign active / closed.
 */
router.patch('/:id/status', requireAuth, requireRole('recruiter', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid campaign ID.' });
    }
    if (!['active', 'closed'].includes(status)) {
      return res.status(400).json({ success: false, message: 'status phải là active hoặc closed.' });
    }

    const campaign = await Campaign.findById(id);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy chiến dịch.' });
    }

    if (req.user.role !== 'admin' && String(campaign.recruiterId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Bạn không sở hữu chiến dịch này.' });
    }

    campaign.status = status;
    await campaign.save();

    return res.status(200).json({
      success: true,
      campaign: campaign.toJSON(),
    });
  } catch (error) {
    console.error('[Toggle Campaign Status Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi cập nhật trạng thái chiến dịch.',
    });
  }
});

/**
 * POST /api/campaigns/:id/submissions
 * Candidate submits their single-attempt Campaign Mode interview report.
 */
router.post('/:id/submissions', requireAuth, async (req, res) => {
  try {
    if (req.user.role === 'recruiter') {
      return res.status(403).json({
        success: false,
        message:
          'Tài khoản Doanh nghiệp không thể tham gia phỏng vấn ứng tuyển. Vui lòng dùng tài khoản Cá nhân (Personal).',
      });
    }

    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid campaign ID.' });
    }

    const campaign = await Campaign.findById(id);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy chiến dịch.' });
    }
    if (campaign.status !== 'active') {
      return res.status(410).json({ success: false, message: 'Chiến dịch này đã đóng.' });
    }

    // Enforce single attempt per candidate per campaign
    const existing = await CampaignSubmission.exists({
      campaignId: campaign._id,
      candidateId: req.user._id,
    });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: 'Bạn đã hoàn thành chiến dịch này. Mỗi ứng viên chỉ được tham gia 1 lần duy nhất.',
      });
    }

    const {
      cvText,
      cvFileName,
      cvSummary,
      overallScore,
      rubricScores,
      transcript,
      proctoringWarnings,
      proctoringEvents,
      durationSeconds,
      aiSummary,
      strengths,
      weaknesses,
    } = req.body || {};

    const parsedScore = Number(overallScore);
    const safeScore = Number.isNaN(parsedScore) ? 0 : Math.min(10, Math.max(0, Number(parsedScore.toFixed(1))));

    const submission = await CampaignSubmission.create({
      campaignId: campaign._id,
      candidateId: req.user._id,
      candidateName: req.user.displayName || req.user.username,
      candidateEmail: req.user.email || '',
      cvText: typeof cvText === 'string' ? cvText.slice(0, 12000) : '',
      cvFileName: typeof cvFileName === 'string' ? cvFileName : '',
      cvSummary: typeof cvSummary === 'string' ? cvSummary : '',
      overallScore: safeScore,
      rubricScores: Array.isArray(rubricScores) ? rubricScores : [],
      transcript: Array.isArray(transcript) ? transcript : [],
      proctoringWarnings: Math.max(0, Number(proctoringWarnings) || 0),
      proctoringEvents: Array.isArray(proctoringEvents) ? proctoringEvents : [],
      durationSeconds: Math.max(0, Number(durationSeconds) || 0),
      aiSummary: typeof aiSummary === 'string' ? aiSummary : '',
      strengths: Array.isArray(strengths) ? strengths : [],
      weaknesses: Array.isArray(weaknesses) ? weaknesses : [],
      reviewStatus: 'pending',
    });

    // Return minimal completion confirmation to candidate (detailed report is for the company)
    return res.status(201).json({
      success: true,
      message: 'Đã hoàn thành phỏng vấn! Báo cáo đã được gửi tới doanh nghiệp.',
      submissionId: String(submission._id),
      completedAt: submission.createdAt,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Bạn đã nộp bài cho chiến dịch này trước đó.',
      });
    }
    console.error('[Submit Campaign Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi nộp kết quả phỏng vấn.',
    });
  }
});

/**
 * GET /api/campaigns/:id/submissions
 * Recruiter/Admin views all candidate submissions sorted by overallScore descending.
 */
router.get('/:id/submissions', requireAuth, requireRole('recruiter', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid campaign ID.' });
    }

    const campaign = await Campaign.findById(id).lean();
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy chiến dịch.' });
    }

    if (req.user.role !== 'admin' && String(campaign.recruiterId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Bạn không có quyền xem ứng viên của chiến dịch này.' });
    }

    const submissions = await CampaignSubmission.find({ campaignId: id })
      .sort({ overallScore: -1, createdAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      campaign,
      count: submissions.length,
      submissions,
    });
  } catch (error) {
    console.error('[Get Campaign Submissions Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi tải danh sách ứng viên.',
    });
  }
});

/**
 * PATCH /api/campaigns/submissions/:submissionId/status
 * Recruiter/Admin updates candidate review status: pending | passed | rejected.
 */
router.patch(
  '/submissions/:submissionId/status',
  requireAuth,
  requireRole('recruiter', 'admin'),
  async (req, res) => {
    try {
      const { submissionId } = req.params;
      const { reviewStatus, recruiterNote } = req.body || {};

      if (!mongoose.Types.ObjectId.isValid(submissionId)) {
        return res.status(400).json({ success: false, message: 'Invalid submissionId.' });
      }

      if (!['pending', 'passed', 'rejected'].includes(reviewStatus)) {
        return res.status(400).json({
          success: false,
          message: 'reviewStatus phải là pending, passed hoặc rejected.',
        });
      }

      const submission = await CampaignSubmission.findById(submissionId);
      if (!submission) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy bài thi ứng viên.' });
      }

      const campaign = await Campaign.findById(submission.campaignId);
      if (
        req.user.role !== 'admin' &&
        (!campaign || String(campaign.recruiterId) !== String(req.user._id))
      ) {
        return res.status(403).json({
          success: false,
          message: 'Bạn không có quyền cập nhật trạng thái ứng viên này.',
        });
      }

      submission.reviewStatus = reviewStatus;
      if (typeof recruiterNote === 'string') {
        submission.recruiterNote = recruiterNote.trim();
      }
      await submission.save();

      return res.status(200).json({
        success: true,
        submission: submission.toJSON(),
      });
    } catch (error) {
      console.error('[Update Submission Status Error]:', error.message);
      return res.status(500).json({
        success: false,
        message: 'Lỗi máy chủ khi cập nhật trạng thái ứng viên.',
      });
    }
  }
);

/**
 * PATCH /api/campaigns/:id/slots
 * Recruiter updates HR available slots and optional custom meeting URL.
 */
router.patch('/:id/slots', requireAuth, requireRole('recruiter', 'admin'), async (req, res) => {
  try {
    const { id } = req.params;
    const { availableSlots, hrMeetingUrl, allowAiInterview, allowHrBooking } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid campaign ID.' });
    }

    const campaign = await Campaign.findById(id);
    if (!campaign) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy chiến dịch.' });
    }
    if (req.user.role !== 'admin' && String(campaign.recruiterId) !== String(req.user._id)) {
      return res.status(403).json({ success: false, message: 'Bạn không sở hữu chiến dịch này.' });
    }

    if (Array.isArray(availableSlots)) {
      campaign.availableSlots = availableSlots
        .filter((s) => s && s.startTime && s.label)
        .map((s, i) => ({
          slotId: String(s.slotId || `slot_${Date.now()}_${i}`),
          label: String(s.label).trim(),
          startTime: new Date(s.startTime),
          isBooked: Boolean(s.isBooked),
        }));
    }
    if (typeof hrMeetingUrl === 'string') {
      campaign.hrMeetingUrl = hrMeetingUrl.trim();
    }
    if (typeof allowAiInterview === 'boolean') {
      campaign.allowAiInterview = allowAiInterview;
    }
    if (typeof allowHrBooking === 'boolean') {
      campaign.allowHrBooking = allowHrBooking;
    }

    await campaign.save();
    return res.status(200).json({ success: true, campaign: campaign.toJSON() });
  } catch (error) {
    console.error('[Update Campaign Slots Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi cập nhật khung giờ HR.',
    });
  }
});

module.exports = router;
