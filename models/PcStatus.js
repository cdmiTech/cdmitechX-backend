const mongoose = require('mongoose');

const pcStatusSchema = new mongoose.Schema({
    pcNumber: {
        type: Number,
        required: true,
        min: 1,
        max: 30
    },
    batchTime: {
        type: String,
        required: true // Specific batch time (for demo) or 'ALL' (for not_working)
    },
    status: {
        type: String,
        enum: ['demo', 'not_working'],
        required: true
    },
    demoStudentName: {
        type: String,
        default: ''
    },
    updatedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
    }
}, { timestamps: true });

pcStatusSchema.index({ pcNumber: 1, batchTime: 1 }, { unique: true });

module.exports = mongoose.model('PcStatus', pcStatusSchema);
