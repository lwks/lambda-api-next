const express = require('express');
const {
  createJob,
  listJobs,
  listCompanyJobs,
  closeJob,
  reopenJob,
  getJob,
  updateJob,
  deleteJob,
  getPrivateJob,
  changeResponsible,
  assignmentHistory,
} = require('../controllers/jobController');
const { requireAccountType } = require('../middleware/auth');
const router = express.Router();
router.post('/', requireAccountType('COMPANY'), createJob);
router.get('/mine', requireAccountType('COMPANY'), listCompanyJobs);
router.get('/mine/:id', requireAccountType('COMPANY'), getPrivateJob);
router.get('/:id/responsaveis/opcoes', requireAccountType('COMPANY'), require('../controllers/jobController').responsibleOptions);
router.get('/:id/responsaveis/historico', requireAccountType('COMPANY'), assignmentHistory);
router.post('/:id/notifications', requireAccountType('COMPANY'), require('../controllers/jobNotificationController').sendNotification);
router.patch('/:id/responsavel', requireAccountType('COMPANY'), changeResponsible);
router.post('/:id/close', requireAccountType('COMPANY'), closeJob);
router.post('/:id/reopen', requireAccountType('COMPANY'), reopenJob);
router.get('/', listJobs);
router.get('/:id', getJob);
router.put('/:id', requireAccountType('COMPANY'), updateJob);
router.delete('/:id', requireAccountType('COMPANY'), deleteJob);
module.exports = router;
