const express = require('express');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const { generateToken, requireAuth } = require('../middleware/auth');

const router = express.Router();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const buildUniqueUsername = async (email, name) => {
  const base = (name || email.split('@')[0] || 'user')
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 32) || 'user';

  let candidate = base.length >= 2 ? base : `u_${base}`;
  const exists = await User.exists({ username: candidate });
  if (!exists) return candidate;

  for (let i = 0; i < 6; i++) {
    const suffix = Math.floor(1000 + Math.random() * 9000);
    const next = `${candidate.slice(0, 24)}_${suffix}`;
    if (!(await User.exists({ username: next }))) {
      return next;
    }
  }
  return `${candidate.slice(0, 20)}_${Date.now().toString().slice(-6)}`;
};

/**
 * POST /api/auth/register
 * Register a Personal (candidate) account with Email + Password (bcrypt) + JWT.
 */
router.post('/register', async (req, res) => {
  try {
    const { email, password, displayName, name } = req.body || {};

    if (typeof email !== 'string' || !EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: 'Email không hợp lệ.',
      });
    }

    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Mật khẩu phải có ít nhất 6 ký tự.',
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const cleanDisplayName = String(displayName || name || normalizedEmail.split('@')[0]).trim();

    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: 'Email này đã được đăng ký. Vui lòng đăng nhập.',
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const username = await buildUniqueUsername(normalizedEmail, cleanDisplayName);

    const configuredAdminEmails = (process.env.ADMIN_EMAILS || 'admin@mockinterview.ai')
      .split(',')
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);

    const assignedRole = configuredAdminEmails.includes(normalizedEmail) ? 'admin' : 'candidate';

    const user = await User.create({
      username,
      displayName: cleanDisplayName,
      email: normalizedEmail,
      passwordHash,
      role: assignedRole,
      businessStatus: 'none',
      xp: 0,
      rank: 'Intern',
      streak: 1,
      badges: [],
      avgScore: 0,
      averageScore: 0,
      totalInterviews: 0,
      lastActiveAt: new Date(),
    });

    const token = generateToken(user);

    return res.status(201).json({
      success: true,
      token,
      user: user.toJSON(),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Email hoặc tên tài khoản đã tồn tại.',
      });
    }
    console.error('[Auth Register Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi đăng ký tài khoản.',
    });
  }
});

/**
 * POST /api/auth/login
 * Authenticate with Email + Password (bcrypt) and return JWT token.
 */
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập Email.',
      });
    }

    if (typeof password !== 'string' || !password) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập mật khẩu.',
      });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail });

    if (!user || !user.passwordHash) {
      return res.status(401).json({
        success: false,
        message: 'Email hoặc mật khẩu không chính xác.',
      });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Email hoặc mật khẩu không chính xác.',
      });
    }

    user.lastActiveAt = new Date();
    await user.save();

    const token = generateToken(user);

    return res.status(200).json({
      success: true,
      token,
      user: user.toJSON(),
    });
  } catch (error) {
    console.error('[Auth Login Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi đăng nhập.',
    });
  }
});

/**
 * GET /api/auth/me
 * Return current authenticated user's fresh profile (including updated role/businessStatus).
 */
router.get('/me', requireAuth, async (req, res) => {
  return res.status(200).json({
    success: true,
    user: req.user.toJSON(),
  });
});

/**
 * PATCH /api/auth/profile
 * Update authenticated user's displayName and avatarUrl (image URL or base64 data URI).
 */
router.patch('/profile', requireAuth, async (req, res) => {
  try {
    const { displayName, avatarUrl } = req.body || {};
    const user = req.user;

    if (typeof displayName === 'string') {
      const cleanName = displayName.trim();
      if (cleanName.length < 2) {
        return res.status(400).json({
          success: false,
          message: 'Tên hiển thị phải có ít nhất 2 ký tự.',
        });
      }
      user.displayName = cleanName.slice(0, 80);
    }

    if (typeof avatarUrl === 'string') {
      if (avatarUrl.length > 3 * 1024 * 1024) {
        return res.status(413).json({
          success: false,
          message: 'Ảnh đại diện quá lớn. Vui lòng chọn ảnh nhỏ hơn 2MB.',
        });
      }
      user.avatarUrl = avatarUrl.trim();
    }

    user.lastActiveAt = new Date();
    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Đã cập nhật hồ sơ cá nhân.',
      user: user.toJSON(),
    });
  } catch (error) {
    console.error('[Auth Update Profile Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi cập nhật hồ sơ.',
    });
  }
});

/**
 * POST /api/auth/business-request
 * Personal user requests upgrade to Business (recruiter) -> status becomes 'pending'.
 */
router.post('/business-request', requireAuth, async (req, res) => {
  try {
    const { companyName, taxCodeOrDomain, description, logoUrl, website } = req.body || {};

    if (typeof companyName !== 'string' || companyName.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập tên công ty (tối thiểu 2 ký tự).',
      });
    }

    if (typeof taxCodeOrDomain !== 'string' || taxCodeOrDomain.trim().length < 3) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập Mã số thuế hoặc Email tên miền công ty.',
      });
    }

    const user = req.user;
    if (user.role === 'recruiter' && user.businessStatus === 'approved') {
      // Allow recruiter to update their company profile without reverting approval
      user.companyProfile = {
        ...(user.companyProfile ? user.companyProfile.toObject() : {}),
        companyName: companyName.trim(),
        taxCodeOrDomain: taxCodeOrDomain.trim(),
        description: typeof description === 'string' ? description.trim() : '',
        logoUrl: typeof logoUrl === 'string' ? logoUrl.trim() : '',
        website: typeof website === 'string' ? website.trim() : '',
      };
      await user.save();
      return res.status(200).json({
        success: true,
        message: 'Đã cập nhật thông tin hồ sơ doanh nghiệp.',
        user: user.toJSON(),
      });
    }

    user.businessStatus = 'pending';
    user.companyProfile = {
      companyName: companyName.trim(),
      taxCodeOrDomain: taxCodeOrDomain.trim(),
      description: typeof description === 'string' ? description.trim() : '',
      logoUrl: typeof logoUrl === 'string' ? logoUrl.trim() : '',
      website: typeof website === 'string' ? website.trim() : '',
      submittedAt: new Date(),
      reviewedAt: null,
      reviewNote: '',
    };

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Đã gửi yêu cầu nâng cấp tài khoản Business. Vui lòng chờ Admin duyệt.',
      user: user.toJSON(),
    });
  } catch (error) {
    console.error('[Business Request Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi gửi yêu cầu nâng cấp Business.',
    });
  }
});

module.exports = router;
