const crypto = require('crypto');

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

module.exports = { verifyAppSecret };
