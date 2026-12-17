const mongoose = require('mongoose');

const roadmapDaySchema = new mongoose.Schema(
  {
    day: {
      type: Number,
      required: true,
      min: 1,
      max: 90,
    },
    periodLabel: {
      type: String,
      default: '',
      trim: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    focus: {
      type: String,
      default: '',
      trim: true,
    },
    tasks: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    resources: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    estimatedMinutes: {
      type: Number,
      default: 45,
      min: 0,
    },
    completed: {
      type: Boolean,
      default: false,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  { _id: false, strict: false }
);

const roadmapSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
      unique: true,
      index: true,
    },
    targetRole: {
      type: String,
      default: '',
      trim: true,
    },
    targetLevel: {
      type: String,
      default: '',
      trim: true,
    },
    durationType: {
      type: String,
      enum: ['14d', '30d', '3m'],
      default: '14d',
    },
    cvContext: {
      type: String,
      default: '',
    },
    title: {
      type: String,
      default: 'Lộ trình luyện phỏng vấn 14 ngày',
      trim: true,
    },
    summary: {
      type: String,
      default: '',
    },
    xpPerDay: {
      type: Number,
      default: 50,
      min: 0,
    },
    days: {
      type: [roadmapDaySchema],
      default: [],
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

module.exports = mongoose.model('Roadmap', roadmapSchema);
