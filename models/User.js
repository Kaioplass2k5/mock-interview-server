const mongoose = require('mongoose');

const companyProfileSchema = new mongoose.Schema(
  {
    companyName: { type: String, trim: true, default: '' },
    taxCodeOrDomain: { type: String, trim: true, default: '' },
    description: { type: String, trim: true, default: '' },
    logoUrl: { type: String, trim: true, default: '' },
    website: { type: String, trim: true, default: '' },
    submittedAt: { type: Date, default: null },
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, trim: true, default: '' },
  },
  { _id: false }
);

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      unique: true,
      trim: true,
      lowercase: true,
      minlength: [2, 'Username must be at least 2 characters'],
      maxlength: [60, 'Username must be at most 60 characters'],
    },
    displayName: {
      type: String,
      trim: true,
      default: '',
      maxlength: [80, 'Display name must be at most 80 characters'],
    },
    avatarUrl: {
      type: String,
      default: '',
    },
    email: {
      type: String,
      unique: true,
      sparse: true,
      trim: true,
      lowercase: true,
    },
    passwordHash: {
      type: String,
      default: '',
    },
    // Legacy PIN kept optional for backward compatibility with existing MongoDB documents
    pin: {
      type: String,
      trim: true,
      default: '',
    },
    role: {
      type: String,
      enum: ['candidate', 'recruiter', 'admin'],
      default: 'candidate',
      index: true,
    },
    businessStatus: {
      type: String,
      enum: ['none', 'pending', 'approved', 'rejected'],
      default: 'none',
      index: true,
    },
    companyProfile: {
      type: companyProfileSchema,
      default: null,
    },
    deviceId: {
      type: String,
      trim: true,
      default: '',
    },
    xp: {
      type: Number,
      default: 0,
      min: 0,
    },
    rank: {
      type: String,
      default: 'Intern',
      trim: true,
    },
    streak: {
      type: Number,
      default: 0,
      min: 0,
    },
    badges: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    averageScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    avgScore: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    totalInterviews: {
      type: Number,
      default: 0,
      min: 0,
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
    defaultCv: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    lastActiveAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.pin;
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform: (_doc, ret) => {
        delete ret.pin;
        delete ret.passwordHash;
        delete ret.__v;
        return ret;
      },
    },
  }
);

userSchema.index({ xp: -1, avgScore: -1 });
userSchema.index({ xp: -1, averageScore: -1 });

module.exports = mongoose.model('User', userSchema);
