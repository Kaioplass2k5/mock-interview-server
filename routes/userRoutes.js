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

/**
 * GET /api/users/leaderboard
 * Return Top 15 users by highest XP (pin hidden).
 */
router.get('/leaderboard', async (_req, res) => {
  try {
    const topUsers = await User.find({})
      .sort({ xp: -1, averageScore: -1, createdAt: 1 })
      .limit(15)
      .select('username rank xp badges averageScore')
      .lean();

    const leaderboard = topUsers.map((user) => ({
      username: user.username,
      rank: user.rank,
      xp: user.xp,
      badgesCount: Array.isArray(user.badges) ? user.badges.length : 0,
      averageScore: user.averageScore,
    }));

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
 * PATCH /api/users/:id/progress
 * Update user's xp, rank, streak, and badges.
 */
router.patch('/:id/progress', async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID format.',
      });
    }

    const { xp, rank, streak, badges } = req.body || {};
    const updates = { lastActiveAt: new Date() };

    if (xp !== undefined) {
      const parsedXp = Number(xp);
      if (Number.isNaN(parsedXp) || parsedXp < 0) {
        return res.status(400).json({
          success: false,
          message: 'xp must be a non-negative number.',
        });
      }
      updates.xp = parsedXp;
    }

    if (rank !== undefined) {
      if (typeof rank !== 'string' || rank.trim().length === 0) {
        return res.status(400).json({
          success: false,
          message: 'rank must be a non-empty string.',
        });
      }
      updates.rank = rank.trim();
    }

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
});

module.exports = router;
