const express = require('express');
const mongoose = require('mongoose');
const User = require('../models/User');

const router = express.Router();

/**
 * POST /api/users/auth
 * Authenticate existing user by username + PIN, or register a new user.
 */
router.post('/auth', async (req, res) => {
  try {
    const { username, pin, deviceId } = req.body || {};

    if (typeof username !== 'string' || username.trim().length < 2) {
      return res.status(400).json({
        success: false,
        message: 'Username is required and must be at least 2 characters.',
      });
    }

    if (pin === undefined || pin === null || String(pin).trim().length < 4) {
      return res.status(400).json({
        success: false,
        message: 'PIN is required and must be at least 4 characters.',
      });
    }

    const normalizedUsername = username.trim().toLowerCase();
    const normalizedPin = String(pin).trim();
    const normalizedDeviceId = typeof deviceId === 'string' ? deviceId.trim() : '';

    const existingUser = await User.findOne({ username: normalizedUsername });

    if (existingUser) {
      if (existingUser.pin !== normalizedPin) {
        return res.status(401).json({
          success: false,
          message: 'Sai mã PIN',
        });
      }

      if (normalizedDeviceId && existingUser.deviceId !== normalizedDeviceId) {
        existingUser.deviceId = normalizedDeviceId;
      }
      existingUser.lastActiveAt = new Date();
      await existingUser.save();

      return res.status(200).json({
        success: true,
        isNewUser: false,
        user: existingUser.toJSON(),
      });
    }

    const newUser = await User.create({
      username: normalizedUsername,
      pin: normalizedPin,
      deviceId: normalizedDeviceId,
      xp: 0,
      rank: 'Intern',
      streak: 0,
      badges: [],
      averageScore: 0,
      lastActiveAt: new Date(),
    });

    return res.status(201).json({
      success: true,
      isNewUser: true,
      user: newUser.toJSON(),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Username already exists. Please try again.',
      });
    }

    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error('[User Auth Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error during authentication.',
    });
  }
});

const computeRankFromXp = (xp) => {
  const val = Number(xp) || 0;
  if (val >= 2300) return 'Tech Lead';
  if (val >= 1300) return 'Senior';
  if (val >= 650) return 'Junior';
  if (val >= 250) return 'Fresher';
  return 'Intern';
};

/**
 * GET /api/users/leaderboard
 * Return Top 15 users sorted by Compound Index { xp: -1, avgScore: -1 } (pin hidden).
 */
router.get('/leaderboard', async (_req, res) => {
  try {
    // Only Personal (candidate) accounts appear on the Top 15 XP Leaderboard; exclude Business (recruiter) & Admin
    const topUsers = await User.find({
      role: { $nin: ['recruiter', 'admin'] },
      businessStatus: { $ne: 'approved' },
      email: { $ne: 'admin@mockinterview.ai' },
    })
      .sort({ xp: -1, avgScore: -1, averageScore: -1, createdAt: 1 })
      .limit(15)
      .select('username displayName avatarUrl rank xp badges avgScore averageScore streak totalInterviews')
      .lean();

    const leaderboard = topUsers.map((user) => {
      const scoreVal =
        typeof user.avgScore === 'number' && user.avgScore > 0
          ? user.avgScore
          : typeof user.averageScore === 'number'
          ? user.averageScore
          : 0;
      const xpVal = Number(user.xp) || 0;
      const displayName =
        typeof user.displayName === 'string' && user.displayName.trim()
          ? user.displayName.trim()
          : user.username;
      return {
        _id: user._id,
        id: String(user._id),
        username: user.username,
        displayName,
        name: displayName,
        avatarUrl: typeof user.avatarUrl === 'string' ? user.avatarUrl : '',
        rank: user.rank || computeRankFromXp(xpVal),
        xp: xpVal,
        badgesCount: Array.isArray(user.badges) ? user.badges.length : 0,
        avgScore: scoreVal,
        averageScore: scoreVal,
        streak: Number(user.streak) || 1,
        totalInterviews: Number(user.totalInterviews) || 0,
      };
    });

    return res.status(200).json({
      success: true,
      count: leaderboard.length,
      leaderboard,
    });
  } catch (error) {
    console.error('[Leaderboard Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching leaderboard.',
    });
  }
});

/**
 * GET /api/users/:id
 * Fetch a single user's profile from MongoDB.
 */
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID format.',
      });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    return res.status(200).json({
      success: true,
      user: user.toJSON(),
    });
  } catch (error) {
    console.error('[Get User Profile Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching user profile.',
    });
  }
});

/**
 * Shared handler for updating user profile/progress (streak, badges, defaultCv, targetRole, targetLevel).
 * Note: XP & avgScore are primarily Backend-driven via POST /api/interviews & PATCH /api/roadmaps/:userId/toggle-day.
 */
const handleUpdateUserProgress = async (req, res) => {
  try {
    const id = req.params.id || req.body?.userId;

    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID format.',
      });
    }

    const { streak, badges, unlockedBadges, defaultCv, targetRole, targetLevel } = req.body || {};
    const updates = { lastActiveAt: new Date() };

    if (streak !== undefined) {
      const parsedStreak = Number(streak);
      if (Number.isNaN(parsedStreak) || parsedStreak < 0) {
        return res.status(400).json({
          success: false,
          message: 'streak must be a non-negative number.',
        });
      }
      updates.streak = parsedStreak;
    }

    if (badges !== undefined) {
      if (!Array.isArray(badges)) {
        return res.status(400).json({
          success: false,
          message: 'badges must be an array.',
        });
      }
      updates.badges = badges;
    } else if (unlockedBadges && typeof unlockedBadges === 'object') {
      updates.badges = Object.entries(unlockedBadges)
        .filter(([, unlockedAt]) => Boolean(unlockedAt))
        .map(([badgeId, unlockedAt]) => ({ id: badgeId, unlockedAt }));
    }

    if (defaultCv !== undefined) {
      updates.defaultCv = defaultCv;
    }
    if (typeof targetRole === 'string') {
      updates.targetRole = targetRole.trim();
    }
    if (typeof targetLevel === 'string') {
      updates.targetLevel = targetLevel.trim();
    }

    const updatedUser = await User.findByIdAndUpdate(
      id,
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!updatedUser) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    return res.status(200).json({
      success: true,
      user: updatedUser.toJSON(),
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error('[Update Progress Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while updating user progress.',
    });
  }
};

router.patch('/:id/progress', handleUpdateUserProgress);
router.put('/:id/sync', handleUpdateUserProgress);
router.post('/sync', handleUpdateUserProgress);

module.exports = router;
