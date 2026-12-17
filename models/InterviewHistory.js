const mongoose = require('mongoose');

const conversationMessageSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      trim: true,
      default: 'user',
    },
    text: {
      type: String,
      default: '',
    },
    content: {
      type: String,
    },
    round: {
      type: String,
      trim: true,
    },
    timestamp: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false, strict: false }
);

const interviewHistorySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      index: true,
    },
    sessionId: {
      type: String,
      trim: true,
      default: '',
      index: true,
    },
    position: {
      type: String,
      required: [true, 'Interview position is required'],
      trim: true,
    },
    level: {
      type: String,
      required: [true, 'Interview level is required'],
      trim: true,
    },
    overallScore: {
      type: Number,
      required: [true, 'overallScore is required'],
      min: 0,
      max: 100,
    },
    overallPassed: {
      type: Boolean,
      default: false,
    },
    completed: {
      type: Boolean,
      default: true,
    },
    // Điểm từng vòng (ví dụ: [{ roundName: 'Technical', score: 85, feedback: '...' }] hoặc object)
    roundScores: {
      type: mongoose.Schema.Types.Mixed,
      default: [],
    },
    // Điểm 6 trục Radar (ví dụ: { technical, algorithms, communication, cvJdMatch, problemSolving, attitude })
    radarScores: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    // Chi tiết Explainable AI cho từng tiêu chí Radar
    criteriaDetails: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    // Chi tiết hội thoại giữa ứng viên và AI
    conversation: {
      type: [conversationMessageSchema],
      default: [],
    },
    // Thư mời nhận việc (Offer Letter) do AI tổng hợp
    offerLetter: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    feedback: {
      type: String,
      default: '',
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    xpEarned: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
  }
);

interviewHistorySchema.index({ userId: 1, createdAt: -1 });
interviewHistorySchema.index({ userId: 1, sessionId: 1 });

module.exports = mongoose.model('InterviewHistory', interviewHistorySchema);
