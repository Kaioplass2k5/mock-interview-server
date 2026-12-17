const mongoose = require('mongoose');

const rubricScoreSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    weight: { type: Number, default: 0 },
    score: { type: Number, min: 0, max: 10, default: 0 },
    reason: { type: String, default: '' },
    evidenceQuote: { type: String, default: '' },
  },
  { _id: false }
);

const transcriptEntrySchema = new mongoose.Schema(
  {
    role: { type: String, enum: ['ai', 'user'], required: true },
    content: { type: String, default: '' },
    timestamp: { type: Date, default: Date.now },
    turnScore: { type: Number },
    turnNote: { type: String },
  },
  { _id: false }
);

const proctoringEventSchema = new mongoose.Schema(
  {
    type: { type: String, default: 'app_background' },
    timestamp: { type: Date, default: Date.now },
  },
  { _id: false }
);

const campaignSubmissionSchema = new mongoose.Schema(
  {
    campaignId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Campaign',
      required: true,
      index: true,
    },
    candidateId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    candidateName: {
      type: String,
      required: true,
      trim: true,
    },
    candidateEmail: {
      type: String,
      default: '',
      trim: true,
    },
    cvText: {
      type: String,
      default: '',
    },
    cvFileName: {
      type: String,
      default: '',
      trim: true,
    },
    cvSummary: {
      type: String,
      default: '',
    },
    overallScore: {
      type: Number,
      required: true,
      min: 0,
      max: 10,
    },
    rubricScores: {
      type: [rubricScoreSchema],
      default: [],
    },
    transcript: {
      type: [transcriptEntrySchema],
      default: [],
    },
    proctoringWarnings: {
      type: Number,
      default: 0,
      min: 0,
    },
    proctoringEvents: {
      type: [proctoringEventSchema],
      default: [],
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    aiSummary: {
      type: String,
      default: '',
    },
    strengths: {
      type: [String],
      default: [],
    },
    weaknesses: {
      type: [String],
      default: [],
    },
    reviewStatus: {
      type: String,
      enum: ['pending', 'passed', 'rejected'],
      default: 'pending',
      index: true,
    },
    recruiterNote: {
      type: String,
      default: '',
      trim: true,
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

// Enforce 1 attempt per candidate per campaign
campaignSubmissionSchema.index({ campaignId: 1, candidateId: 1 }, { unique: true });
campaignSubmissionSchema.index({ campaignId: 1, overallScore: -1, createdAt: -1 });

module.exports = mongoose.model('CampaignSubmission', campaignSubmissionSchema);
