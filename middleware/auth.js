const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');

const getJwtSecret = () =>
  process.env.JWT_SECRET ||
  process.env.APP_SECRET_KEY ||
  'mockinterview-ai-jwt-secret-change-me';

const generateToken = (user) => {
  return jwt.sign(
    {
      sub: String(user._id),
      role: user.role || 'candidate',
      email: user.email || '',
      username: user.username || '',
    },
    getJwtSecret(),
    { expiresIn: '30d' }
  );
};

/**
 * Middleware to verify x-app-secret header against process.env.APP_SECRET_KEY.
 * If APP_SECRET_KEY is not configured in .env, the check is bypassed.
 */
const verifyAppSecret = (req, res, next) => {
  const configuredSecret = process.env.APP_SECRET_KEY;

  if (!configuredSecret || configuredSecret.trim() === '') {
    return next();
  }

  const incomingSecret = req.headers['x-app-secret'];

  if (typeof incomingSecret !== 'string' || incomingSecret.length === 0) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: Missing x-app-secret header',
    });
  }

  const expectedBuf = Buffer.from(configuredSecret, 'utf8');
  const incomingBuf = Buffer.from(incomingSecret, 'utf8');

  if (
    expectedBuf.length !== incomingBuf.length ||
    !crypto.timingSafeEqual(expectedBuf, incomingBuf)
  ) {
    return res.status(401).json({
      success: false,
      message: 'Unauthorized: Invalid x-app-secret header',
    });
  }

  return next();
};

/**
 * Middleware to verify JWT Bearer token and attach fresh user document to req.user.
 */
const requireAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Vui lòng đăng nhập để tiếp tục (thiếu JWT token).',
      });
    }

    let decoded;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch {
      return res.status(401).json({
        success: false,
        message: 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.',
      });
    }

    const user = await User.findById(decoded.sub);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Tài khoản không tồn tại.',
      });
    }

    req.user = user;
    return next();
  } catch (error) {
    console.error('[requireAuth Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal authentication error.',
    });
  }
};

/**
 * Optional auth middleware: attaches req.user if valid Bearer token is present, otherwise continues.
 */
const optionalAuth = async (req, _res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return next();

    const decoded = jwt.verify(token, getJwtSecret());
    const user = await User.findById(decoded.sub);
    if (user) {
      req.user = user;
    }
  } catch {
    // Ignore invalid optional token
  }
  return next();
};

/**
 * Role-based authorization middleware (must be used after requireAuth).
 */
const requireRole = (...allowedRoles) => (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({
      success: false,
      message: 'Vui lòng đăng nhập.',
    });
  }
  if (!allowedRoles.includes(req.user.role)) {
    return res.status(403).json({
      success: false,
      message: 'Bạn không có quyền truy cập chức năng này.',
    });
  }
  return next();
};

module.exports = {
  verifyAppSecret,
  generateToken,
  requireAuth,
  optionalAuth,
  requireRole,
};
