const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      unique: true,
      trim: true,
      lowercase: true,
      minlength: [2, 'Username must be at least 2 characters'],
      maxlength: [50, 'Username must be at most 50 characters'],
    },
    pin: {
      type: String,
      required: [true, 'PIN is required'],
      trim: true,
      minlength: [4, 'PIN must be at least 4 characters'],
      maxlength: [20, 'PIN must be at most 20 characters'],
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
        delete ret.__v;
        return ret;
      },
    },
    toObject: {
      transform: (_doc, ret) => {
        delete ret.pin;
        delete ret.__v;
        return ret;
      },
    },
  }
);

userSchema.index({ xp: -1, averageScore: -1 });

module.exports = mongoose.model('User', userSchema);
