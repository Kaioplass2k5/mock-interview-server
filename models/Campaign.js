const mongoose = require('mongoose');

const rubricItemSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    weight: {
      type: Number,
      required: true,
      min: 1,
      max: 100,
    },
  },
  { _id: false }
);

const availableSlotSchema = new mongoose.Schema(
  {
    slotId: { type: String, required: true, trim: true },
    label: { type: String, required: true, trim: true },
    startTime: { type: Date, required: true },
    isBooked: { type: Boolean, default: false },
  },
  { _id: false }
);

const campaignSchema = new mongoose.Schema(
  {
    recruiterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'recruiterId is required'],
      index: true,
    },
    companyName: {
      type: String,
      required: [true, 'companyName is required'],
      trim: true,
    },
    companyLogo: {
      type: String,
      default: '',
      trim: true,
    },
    title: {
      type: String,
      required: [true, 'Campaign title is required'],
      trim: true,
    },
    position: {
      type: String,
      default: 'Fullstack',
      trim: true,
    },
    level: {
      type: String,
      default: 'Junior',
      trim: true,
    },
    jdText: {
      type: String,
      required: [true, 'Job description (jdText) is required'],
      trim: true,
    },
    roundsCount: {
      type: Number,
      default: 2,
      min: 1,
      max: 3,
    },
    timeLimitMinutes: {
      type: Number,
      default: 20,
      min: 5,
      max: 90,
    },
    mandatoryQuestions: {
      type: [String],
      default: [],
    },
    aiPersona: {
      type: String,
      enum: ['friendly_hr', 'strict_lead'],
      default: 'strict_lead',
    },
    language: {
      type: String,
      enum: ['vi', 'en'],
      default: 'vi',
    },
    rubric: {
      type: [rubricItemSchema],
      default: [
        { name: 'Chuyên môn kỹ thuật', weight: 40 },
        { name: 'Giải quyết vấn đề', weight: 30 },
        { name: 'Giao tiếp & Văn hóa', weight: 30 },
      ],
    },
    visibility: {
      type: String,
      enum: ['public', 'private'],
      default: 'public',
      index: true,
    },
    inviteCode: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'closed'],
      default: 'active',
      index: true,
    },
    allowAiInterview: {
      type: Boolean,
      default: true,
    },
    allowHrBooking: {
      type: Boolean,
      default: true,
    },
    hrMeetingUrl: {
      type: String,
      default: '',
      trim: true,
    },
    availableSlots: {
      type: [availableSlotSchema],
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

campaignSchema.index({ visibility: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('Campaign', campaignSchema);
