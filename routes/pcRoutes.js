const express = require('express');
const router = express.Router();
const { getPcOverview, updatePcStatus } = require('../controllers/pcController');
const { protect, authorize } = require('../middleware/authMiddleware');

router.get('/', protect, authorize('faculty', 'admin'), getPcOverview);
router.put('/:pcNumber', protect, authorize('faculty', 'admin'), updatePcStatus);

module.exports = router;
