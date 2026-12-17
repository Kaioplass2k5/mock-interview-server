const express = require('express');
const mongoose = require('mongoose');
const Roadmap = require('../models/Roadmap');
const User = require('../models/User');

const router = express.Router();

const DEFAULT_XP_PER_DAY = 35;
const ALLOWED_DURATION_TYPES = new Set(['14d', '30d', '3m']);

const computeRankFromXp = (xp) => {
  const val = Number(xp) || 0;
  if (val >= 2300) return 'Tech Lead';
  if (val >= 1300) return 'Senior';
  if (val >= 650) return 'Junior';
  if (val >= 250) return 'Fresher';
  return 'Intern';
};

/**
 * GET /api/roadmaps/:userId
 * Fetch the user's current 14-day learning roadmap.
 */
router.get('/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid userId format.',
      });
    }

    const roadmap = await Roadmap.findOne({ userId });

    if (!roadmap) {
      return res.status(404).json({
        success: false,
        message: 'Roadmap not found for this user.',
        roadmap: null,
      });
    }

    return res.status(200).json({
      success: true,
      roadmap: roadmap.toJSON(),
    });
  } catch (error) {
    console.error('[Get Roadmap Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching roadmap.',
    });
  }
});

/**
 * POST /api/roadmaps
 * Save or overwrite a user's 14-day AI-generated roadmap.
 */
router.post('/', async (req, res) => {
  try {
    const {
      userId,
      targetRole,
      targetLevel,
      durationType,
      cvContext,
      title,
      summary,
      xpPerDay,
      days,
    } = req.body || {};

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid userId is required.',
      });
    }

    if (!Array.isArray(days) || days.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'days must be a non-empty array of roadmap day objects.',
      });
    }

    const userExists = await User.exists({ _id: userId });
    if (!userExists) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    const resolvedDurationType = ALLOWED_DURATION_TYPES.has(durationType)
      ? durationType
      : '14d';

    const defaultPeriodPrefix =
      resolvedDurationType === '30d'
        ? 'Tuần'
        : resolvedDurationType === '3m'
        ? 'Tháng'
        : 'Ngày';

    const normalizedDays = days.map((item, index) => {
      const dayNum = Number(item.day) || index + 1;
      const isCompleted = Boolean(item.completed);
      return {
        ...item,
        day: dayNum,
        periodLabel:
          typeof item.periodLabel === 'string' && item.periodLabel.trim().length > 0
            ? item.periodLabel.trim()
            : `${defaultPeriodPrefix} ${dayNum}`,
        title:
          typeof item.title === 'string' && item.title.trim().length > 0
            ? item.title.trim()
            : `${defaultPeriodPrefix} ${dayNum}`,
        focus:
          typeof item.focus === 'string'
            ? item.focus.trim()
            : typeof item.focusArea === 'string'
            ? item.focusArea.trim()
            : '',
        tasks: Array.isArray(item.tasks) ? item.tasks : [],
        resources: Array.isArray(item.resources)
          ? item.resources
          : item.resourceHint
          ? [item.resourceHint]
          : [],
        estimatedMinutes:
          typeof item.estimatedMinutes === 'number' && item.estimatedMinutes >= 0
            ? item.estimatedMinutes
            : 45,
        completed: isCompleted,
        completedAt: isCompleted ? item.completedAt || new Date() : null,
      };
    });

    const parsedXpPerDay =
      xpPerDay !== undefined && !Number.isNaN(Number(xpPerDay)) && Number(xpPerDay) >= 0
        ? Number(xpPerDay)
        : DEFAULT_XP_PER_DAY;

    const defaultTitle =
      resolvedDurationType === '30d'
        ? 'Lộ trình luyện phỏng vấn 30 ngày (4 tuần)'
        : resolvedDurationType === '3m'
        ? 'Lộ trình phát triển sự nghiệp 3 tháng'
        : 'Lộ trình luyện phỏng vấn 14 ngày';

    const roadmap = await Roadmap.findOneAndUpdate(
      { userId },
      {
        $set: {
          userId,
          targetRole: typeof targetRole === 'string' ? targetRole.trim() : '',
          targetLevel: typeof targetLevel === 'string' ? targetLevel.trim() : '',
          durationType: resolvedDurationType,
          cvContext: typeof cvContext === 'string' ? cvContext.slice(0, 4000) : '',
          title:
            typeof title === 'string' && title.trim().length > 0
              ? title.trim()
              : defaultTitle,
          summary: typeof summary === 'string' ? summary : '',
          xpPerDay: parsedXpPerDay,
          days: normalizedDays,
        },
      },
      {
        new: true,
        upsert: true,
        runValidators: true,
        setDefaultsOnInsert: true,
      }
    );

    return res.status(201).json({
      success: true,
      roadmap: roadmap.toJSON(),
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error('[Save Roadmap Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while saving roadmap.',
    });
  }
});

/**
 * PATCH /api/roadmaps/:userId/toggle-day
 * Toggle completion status of a specific day in the user's roadmap and update user's XP.
 */
router.patch('/:userId/toggle-day', async (req, res) => {
  try {
    const { userId } = req.params;
    const { day, completed, xpReward } = req.body || {};

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid userId format.',
      });
    }

    const dayNumber = Number(day);
    if (!Number.isInteger(dayNumber) || dayNumber < 1) {
      return res.status(400).json({
        success: false,
        message: 'day must be a positive integer (e.g., 1 to 14).',
      });
    }

    const [roadmap, user] = await Promise.all([
      Roadmap.findOne({ userId }),
      User.findById(userId),
    ]);

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    if (!roadmap) {
      return res.status(404).json({
        success: false,
        message: 'Roadmap not found for this user.',
      });
    }

    const targetDay = roadmap.days.find((d) => d.day === dayNumber);
    if (!targetDay) {
      return res.status(404).json({
        success: false,
        message: `Day ${dayNumber} not found in roadmap.`,
      });
    }

    const previousCompleted = Boolean(targetDay.completed);
    const nextCompleted = typeof completed === 'boolean' ? completed : !previousCompleted;

    targetDay.completed = nextCompleted;
    targetDay.completedAt = nextCompleted ? new Date() : null;

    const rewardAmount =
      xpReward !== undefined && !Number.isNaN(Number(xpReward)) && Number(xpReward) >= 0
        ? Number(xpReward)
        : roadmap.xpPerDay || DEFAULT_XP_PER_DAY;

    let xpDelta = 0;
    if (!previousCompleted && nextCompleted) {
      xpDelta = rewardAmount;
    } else if (previousCompleted && !nextCompleted) {
      xpDelta = -rewardAmount;
    }

    if (xpDelta !== 0) {
      user.xp = Math.max(0, (user.xp || 0) + xpDelta);
      user.rank = computeRankFromXp(user.xp);
      user.lastActiveAt = new Date();
      await user.save();
    }

    await roadmap.save();

    return res.status(200).json({
      success: true,
      day: targetDay,
      xpDelta,
      userXp: user.xp,
      userRank: user.rank,
      roadmap: roadmap.toJSON(),
    });
  } catch (error) {
    console.error('[Toggle Roadmap Day Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while toggling roadmap day.',
    });
  }
});

module.exports = router;
