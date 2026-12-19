const Student = require('../models/Student');
const PcStatus = require('../models/PcStatus');

const TOTAL_PCS = 30;
const VALID_BATCHES = ['8 to 10', '10 to 12', '12 to 2', '2 to 4', '4 to 6', '6 to 8'];

// @desc    Get all 30 PCs status for a given batch
// @route   GET /api/pcs
// @access  Private (Faculty/Admin)
const getPcOverview = async (req, res) => {
    try {
        const requestedBatch = req.query.batchTime;
        const selectedBatch = VALID_BATCHES.includes(requestedBatch) ? requestedBatch : VALID_BATCHES[0];

        const statusRecords = await PcStatus.find({
            $or: [
                { batchTime: 'ALL', status: 'not_working' },
                { batchTime: selectedBatch }
            ]
        }).populate({
            path: 'studentId',
            select: 'name email batchTime courseCompleted jobDone courseId facultyId',
            populate: [
                { path: 'courseId', select: 'name' },
                { path: 'facultyId', select: 'name' }
            ]
        });

        const notWorkingSet = new Set();
        const assignedByPc = new Map();
        const demoByPc = new Map();

        statusRecords.forEach((record) => {
            if (record.status === 'not_working' && record.batchTime === 'ALL') {
                notWorkingSet.add(record.pcNumber);
            } else if (
                record.status === 'assigned' &&
                record.batchTime === selectedBatch &&
                record.studentId &&
                !record.studentId.courseCompleted &&
                !record.studentId.jobDone
            ) {
                assignedByPc.set(record.pcNumber, record.studentId);
            } else if (record.status === 'demo' && record.batchTime === selectedBatch) {
                demoByPc.set(record.pcNumber, record);
            }
        });

        const summary = {
            total: TOTAL_PCS,
            assigned: 0,
            demo: 0,
            notWorking: 0,
            available: 0
        };

        const pcs = [];
        for (let pcNumber = 1; pcNumber <= TOTAL_PCS; pcNumber++) {
            const assignedStudent = assignedByPc.get(pcNumber);
            const demoEntry = demoByPc.get(pcNumber);

            if (notWorkingSet.has(pcNumber)) {
                summary.notWorking++;
                pcs.push({
                    pcNumber,
                    status: 'not_working',
                    demoStudentName: '',
                    student: null
                });
            } else if (assignedStudent) {
                summary.assigned++;
                pcs.push({
                    pcNumber,
                    status: 'assigned',
                    demoStudentName: '',
                    student: {
                        _id: assignedStudent._id,
                        name: assignedStudent.name,
                        email: assignedStudent.email,
                        batchTime: assignedStudent.batchTime,
                        courseName: assignedStudent.courseId?.name || '',
                        facultyName: assignedStudent.facultyId?.name || ''
                    }
                });
            } else if (demoEntry) {
                summary.demo++;
                pcs.push({
                    pcNumber,
                    status: 'demo',
                    demoStudentName: demoEntry.demoStudentName || 'Demo Student',
                    student: null
                });
            } else {
                summary.available++;
                pcs.push({
                    pcNumber,
                    status: 'available',
                    demoStudentName: '',
                    student: null
                });
            }
        }

        res.status(200).json({
            batchTime: selectedBatch,
            batches: VALID_BATCHES,
            summary,
            pcs
        });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Update PC status (assigned, demo, not_working, or available) for a batch
// @route   PUT /api/pcs/:pcNumber
// @access  Private (Faculty/Admin)
const updatePcStatus = async (req, res) => {
    try {
        const pcNumber = parseInt(req.params.pcNumber, 10);
        if (!Number.isInteger(pcNumber) || pcNumber < 1 || pcNumber > TOTAL_PCS) {
            return res.status(400).json({ message: `PC number must be between 1 and ${TOTAL_PCS}` });
        }

        const { status, batchTime, demoStudentName, studentId } = req.body;
        if (!['assigned', 'demo', 'not_working', 'available'].includes(status)) {
            return res.status(400).json({ message: 'Invalid PC status' });
        }

        const selectedBatch = VALID_BATCHES.includes(batchTime) ? batchTime : VALID_BATCHES[0];

        if (status === 'available') {
            await Promise.all([
                PcStatus.deleteOne({ pcNumber, batchTime: 'ALL', status: 'not_working' }),
                PcStatus.deleteOne({ pcNumber, batchTime: selectedBatch })
            ]);
            return res.status(200).json({ pcNumber, status: 'available' });
        }

        if (status === 'not_working') {
            await PcStatus.findOneAndUpdate(
                { pcNumber, batchTime: 'ALL' },
                {
                    pcNumber,
                    batchTime: 'ALL',
                    status: 'not_working',
                    studentId: null,
                    demoStudentName: '',
                    updatedBy: req.user.id
                },
                { upsert: true, new: true }
            );
            return res.status(200).json({ pcNumber, status: 'not_working' });
        }

        const notWorking = await PcStatus.findOne({ pcNumber, batchTime: 'ALL', status: 'not_working' });
        if (notWorking) {
            return res.status(400).json({ message: `PC ${pcNumber} is currently marked as Not Working` });
        }

        if (status === 'assigned') {
            if (!studentId) {
                return res.status(400).json({ message: 'Please select a student to assign' });
            }

            const student = await Student.findById(studentId).select('name courseCompleted jobDone');
            if (!student) {
                return res.status(404).json({ message: 'Student not found' });
            }
            if (student.courseCompleted || student.jobDone) {
                return res.status(400).json({ message: 'Cannot assign PC to a completed or deactivated student' });
            }

            const existingSeat = await PcStatus.findOne({
                pcNumber,
                batchTime: selectedBatch,
                status: 'assigned'
            }).populate('studentId', 'name courseCompleted jobDone');

            if (
                existingSeat &&
                existingSeat.studentId &&
                !existingSeat.studentId.courseCompleted &&
                !existingSeat.studentId.jobDone &&
                existingSeat.studentId._id.toString() !== studentId.toString()
            ) {
                return res.status(400).json({
                    message: `PC ${pcNumber} is already assigned to ${existingSeat.studentId.name} in ${selectedBatch} batch`
                });
            }

            // Ensure a student only occupies one PC per batch while allowing multi-batch assignments
            await PcStatus.deleteMany({
                batchTime: selectedBatch,
                status: 'assigned',
                studentId,
                pcNumber: { $ne: pcNumber }
            });

            const updated = await PcStatus.findOneAndUpdate(
                { pcNumber, batchTime: selectedBatch },
                {
                    pcNumber,
                    batchTime: selectedBatch,
                    status: 'assigned',
                    studentId,
                    demoStudentName: '',
                    updatedBy: req.user.id
                },
                { upsert: true, new: true }
            );

            return res.status(200).json(updated);
        }

        // status === 'demo'
        const trimmedName = (demoStudentName || '').trim();
        if (!trimmedName) {
            return res.status(400).json({ message: 'Please enter the demo student name' });
        }

        const existingAssigned = await PcStatus.findOne({
            pcNumber,
            batchTime: selectedBatch,
            status: 'assigned'
        }).populate('studentId', 'name courseCompleted jobDone');

        if (
            existingAssigned &&
            existingAssigned.studentId &&
            !existingAssigned.studentId.courseCompleted &&
            !existingAssigned.studentId.jobDone
        ) {
            return res.status(400).json({
                message: `PC ${pcNumber} is already assigned to ${existingAssigned.studentId.name} in ${selectedBatch} batch`
            });
        }

        const updated = await PcStatus.findOneAndUpdate(
            { pcNumber, batchTime: selectedBatch },
            {
                pcNumber,
                batchTime: selectedBatch,
                status: 'demo',
                studentId: null,
                demoStudentName: trimmedName,
                updatedBy: req.user.id
            },
            { upsert: true, new: true }
        );

        res.status(200).json(updated);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

module.exports = {
    getPcOverview,
    updatePcStatus
};
