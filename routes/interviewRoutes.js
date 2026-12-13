const express = require('express');
const mongoose = require('mongoose');
const InterviewHistory = require('../models/InterviewHistory');
const User = require('../models/User');

const router = express.Router();

/**
 * Recalculate and persist a user's averageScore from all their interview records.
 * @param {string|mongoose.Types.ObjectId} userId
 * @returns {Promise<number>}
 */
const recalculateUserAverageScore = async (userId) => {
  const objectId = new mongoose.Types.ObjectId(userId);
  const stats = await InterviewHistory.aggregate([
    { $match: { userId: objectId } },
    {
      $group: {
        _id: '$userId',
        avgScore: { $avg: '$overallScore' },
      },
    },
  ]);

  const averageScore =
    stats.length > 0 && typeof stats[0].avgScore === 'number'
      ? Math.round(stats[0].avgScore * 10) / 10
      : 0;

  await User.findByIdAndUpdate(objectId, {
    $set: { averageScore, lastActiveAt: new Date() },
  });

  return averageScore;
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
 * Save a new interview result and automatically recalculate user's averageScore.
 */
router.post('/', async (req, res) => {
  try {
    const {
      userId,
      position,
      level,
      overallScore,
      roundScores,
      radarScores,
      conversation,
      offerLetter,
      feedback,
      durationSeconds,
      xpEarned,
    } = req.body || {};

    if (!userId || !mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        success: false,
        message: 'A valid userId is required.',
      });
    }

    if (typeof position !== 'string' || position.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'position is required.',
      });
    }

    if (typeof level !== 'string' || level.trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'level is required.',
      });
    }

    const parsedScore = Number(overallScore);
    if (overallScore === undefined || overallScore === null || Number.isNaN(parsedScore) || parsedScore < 0 || parsedScore > 100) {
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

    const interview = await InterviewHistory.create({
      userId,
      position: position.trim(),
      level: level.trim(),
      overallScore: parsedScore,
      roundScores: roundScores !== undefined ? roundScores : [],
      radarScores: radarScores !== undefined ? radarScores : {},
      conversation: Array.isArray(conversation) ? conversation : [],
      offerLetter: offerLetter !== undefined ? offerLetter : null,
      feedback: typeof feedback === 'string' ? feedback : '',
      durationSeconds: typeof durationSeconds === 'number' && durationSeconds >= 0 ? durationSeconds : 0,
      xpEarned: typeof xpEarned === 'number' && xpEarned >= 0 ? xpEarned : 0,
    });

    const averageScore = await recalculateUserAverageScore(userId);

    return res.status(201).json({
      success: true,
      interview: interview.toJSON(),
      averageScore,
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
 * Delete an interview history record and recalculate the user's averageScore.
 */
router.delete('/:id', async (req, res) => {
  try {
    const { id } = req.params;

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid interview ID format.',
      });
    }

    const deleted = await InterviewHistory.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: 'Interview record not found.',
      });
    }

    const averageScore = await recalculateUserAverageScore(deleted.userId);

    return res.status(200).json({
      success: true,
      message: 'Interview history deleted successfully.',
      deletedId: id,
      averageScore,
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
