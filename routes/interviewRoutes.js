const express = require('express');
const mongoose = require('mongoose');
const InterviewHistory = require('../models/InterviewHistory');
const User = require('../models/User');

const router = express.Router();

/**
 * Compute Rank tier from total XP (mirrors mobile RANK_TIERS).
 * @param {number} xp
 * @returns {string}
 */
const computeRankFromXp = (xp) => {
  const val = Number(xp) || 0;
  if (val >= 2300) return 'Tech Lead';
  if (val >= 1300) return 'Senior';
  if (val >= 650) return 'Junior';
  if (val >= 250) return 'Fresher';
  return 'Intern';
};

/**
 * Compute XP earned for an interview session on the backend.
 */
const computeServerXpForSession = ({ overallScore, overallPassed, completed, xpEarned }) => {
  if (typeof xpEarned === 'number' && !Number.isNaN(xpEarned) && xpEarned > 0) {
    return Math.min(600, Math.round(xpEarned));
  }
  const score = Number(overallScore) || 0;
  if (completed) {
    if (overallPassed || score >= 6.5) {
      return Math.round(150 + Math.min(10, score) * 20);
    }
    return Math.round(50 + Math.min(10, score) * 8);
  }
  return Math.round(25 + Math.min(10, score) * 5);
};

/**
 * Recalculate and persist a user's avgScore, averageScore, totalInterviews, and rank
 * from all their interview records in MongoDB.
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {number} [xpDelta=0]
 * @returns {Promise<{ avgScore: number, averageScore: number, totalInterviews: number, user: object | null }>}
 */
const syncUserStatsFromInterviews = async (userId, xpDelta = 0) => {
  const objectId = new mongoose.Types.ObjectId(userId);
  const stats = await InterviewHistory.aggregate([
    { $match: { userId: objectId } },
    {
      $group: {
        _id: '$userId',
        avgScore: { $avg: '$overallScore' },
        totalInterviews: { $sum: 1 },
      },
    },
  ]);

  const avgScore =
    stats.length > 0 && typeof stats[0].avgScore === 'number'
      ? Math.round(stats[0].avgScore * 10) / 10
      : 0;
  const totalInterviews =
    stats.length > 0 && typeof stats[0].totalInterviews === 'number'
      ? stats[0].totalInterviews
      : 0;

  const updateOps = {
    $set: {
      avgScore,
      averageScore: avgScore,
      totalInterviews,
      lastActiveAt: new Date(),
    },
  };

  if (typeof xpDelta === 'number' && xpDelta !== 0) {
    updateOps.$inc = { xp: xpDelta };
  }

  const updatedUser = await User.findByIdAndUpdate(objectId, updateOps, { new: true });

  if (updatedUser) {
    const safeXp = Math.max(0, updatedUser.xp || 0);
    const nextRank = computeRankFromXp(safeXp);
    if (updatedUser.xp !== safeXp || updatedUser.rank !== nextRank) {
      updatedUser.xp = safeXp;
      updatedUser.rank = nextRank;
      await updatedUser.save();
    }
  }

  return {
    avgScore,
    averageScore: avgScore,
    totalInterviews,
    user: updatedUser ? updatedUser.toJSON() : null,
  };
};

/**
 * GET /api/interviews/:userId
 * Fetch interview history for a user, sorted newest first.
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

    const interviews = await InterviewHistory.find({ userId })
      .sort({ createdAt: -1 })
      .lean();

    return res.status(200).json({
      success: true,
      count: interviews.length,
      interviews,
    });
  } catch (error) {
    console.error('[Get Interviews Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while fetching interview history.',
    });
  }
});

/**
 * POST /api/interviews
 * Save (or upsert by sessionId) an interview result and atomically update user's
 * xp ($inc), totalInterviews, avgScore/averageScore, and rank on Backend.
 */
router.post('/', async (req, res) => {
  try {
    const {
      userId,
      sessionId,
      position,
      role,
      level,
      overallScore,
      overallPassed,
      completed,
      roundScores,
      radarScores,
      criteriaDetails,
      conversation,
      offerLetter,
      feedback,
      durationSeconds,
      xpEarned,
      campaign,
    } = req.body || {};

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid userId is required.',
      });
    }

    const resolvedPosition =
      (typeof position === 'string' && position.trim()) ||
      (typeof role === 'string' && role.trim()) ||
      (typeof campaign?.config?.role === 'string' && campaign.config.role.trim()) ||
      '';

    if (!resolvedPosition) {
      return res.status(400).json({
        success: false,
        message: 'position (or role) is required.',
      });
    }

    const resolvedLevel =
      (typeof level === 'string' && level.trim()) ||
      (typeof campaign?.config?.level === 'string' && campaign.config.level.trim()) ||
      'Junior';

    const parsedScore = Number(overallScore);
    if (
      overallScore === undefined ||
      overallScore === null ||
      Number.isNaN(parsedScore) ||
      parsedScore < 0 ||
      parsedScore > 100
    ) {
      return res.status(400).json({
        success: false,
        message: 'overallScore is required and must be a number between 0 and 100.',
      });
    }

    const userExists = await User.exists({ _id: userId });
    if (!userExists) {
      return res.status(404).json({
        success: false,
        message: 'User not found.',
      });
    }

    const normalizedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    const resolvedCompleted = completed !== undefined ? Boolean(completed) : true;
    const resolvedPassed =
      overallPassed !== undefined ? Boolean(overallPassed) : parsedScore >= 6.5;

    const computedXp = computeServerXpForSession({
      overallScore: parsedScore,
      overallPassed: resolvedPassed,
      completed: resolvedCompleted,
      xpEarned: typeof xpEarned === 'number' ? xpEarned : campaign?.xpEarned,
    });

    const recordPayload = {
      userId,
      sessionId: normalizedSessionId,
      position: resolvedPosition,
      level: resolvedLevel,
      overallScore: parsedScore,
      overallPassed: resolvedPassed,
      completed: resolvedCompleted,
      roundScores: roundScores !== undefined ? roundScores : [],
      radarScores: radarScores !== undefined ? radarScores : {},
      criteriaDetails: Array.isArray(criteriaDetails) ? criteriaDetails : [],
      conversation: Array.isArray(conversation) ? conversation : [],
      offerLetter: offerLetter !== undefined ? offerLetter : null,
      feedback: typeof feedback === 'string' ? feedback : '',
      durationSeconds:
        typeof durationSeconds === 'number' && durationSeconds >= 0 ? durationSeconds : 0,
      xpEarned: computedXp,
    };

    let interview;
    let xpDelta = computedXp;

    if (normalizedSessionId) {
      const existing = await InterviewHistory.findOne({
        userId,
        sessionId: normalizedSessionId,
      });

      if (existing) {
        const prevXp = Number(existing.xpEarned) || 0;
        xpDelta = Math.max(0, computedXp - prevXp);
        recordPayload.xpEarned = Math.max(prevXp, computedXp);
        Object.assign(existing, recordPayload);
        interview = await existing.save();
      } else {
        interview = await InterviewHistory.create(recordPayload);
      }
    } else {
      interview = await InterviewHistory.create(recordPayload);
    }

    const synced = await syncUserStatsFromInterviews(userId, xpDelta);

    return res.status(201).json({
      success: true,
      interview: interview.toJSON(),
      xpDelta,
      averageScore: synced.averageScore,
      avgScore: synced.avgScore,
      totalInterviews: synced.totalInterviews,
      user: synced.user,
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: error.message,
      });
    }

    console.error('[Create Interview Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while saving interview history.',
    });
  }
});

/**
 * DELETE /api/interviews/:id
 * Delete an interview history record (by MongoDB _id or client sessionId)
 * and recalculate the user's avgScore & totalInterviews.
 */
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    let deleted = null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      deleted = await InterviewHistory.findByIdAndDelete(id);
    }
    if (!deleted) {
      deleted = await InterviewHistory.findOneAndDelete({ sessionId: id });
    }

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Interview record not found.',
      });
    }

    const synced = await syncUserStatsFromInterviews(deleted.userId, 0);

    return res.status(200).json({
      success: true,
      message: 'Interview history deleted successfully.',
      deletedId: id,
      averageScore: synced.averageScore,
      avgScore: synced.avgScore,
      totalInterviews: synced.totalInterviews,
      user: synced.user,
    });
  } catch (error) {
    console.error('[Delete Interview Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while deleting interview history.',
    });
  }
});

module.exports = router;
