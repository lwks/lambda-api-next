const { createEntityService } = require('../services/entityServiceFactory');
const { TABLE_NAMES } = require('../config/tableNames');
const accessService = require('../services/companyAccessService');
const lifecycle = require('../services/jobLifecycleService');
const { validateMessage } = require('./emailController');
const { sendEmail } = require('../services/emailService');
const { ValidationError, ForbiddenError } = require('../utils/errors');
const { success } = require('../utils/response');

async function sendNotification(req, res, next) {
  try {
    const body = req.body;
    if (!body || typeof body.candidateId !== 'string' || !body.candidateId.trim()
      || !Number.isSafeInteger(body.ciclo) || body.ciclo < 1
      || Object.keys(body).some(key => !['candidateId', 'ciclo', 'subject', 'text'].includes(key))) throw new ValidationError('Mensagem inválida.');
    const jobService = createEntityService('job', TABLE_NAMES.job);
    const job = await jobService.findById(req.params.id, { consistentRead: true });
    await accessService.authorizeJob(req.auth, job, 'enviar');
    const candidate = await createEntityService('candidate', TABLE_NAMES.candidate).findById(body.candidateId, { consistentRead: true });
    if (candidate.guid_vaga !== job.guid_id) throw new ForbiddenError('Candidato de outra vaga.');
    if (lifecycle.applicationCycle(candidate) !== body.ciclo || body.ciclo !== lifecycle.cycleOf(job)) throw Object.assign(new Error('Ciclo indisponível para envio.'), { statusCode: 409 });
    // Validate content even if this candidate has no address.
    const address = [candidate.contato, candidate.email, candidate.cd_email].find(value => typeof value === 'string' && value.trim());
    const message = validateMessage({ to: address || 'missing@example.invalid', subject: body.subject, text: body.text });
    if (!address) return success(res, { status: 'skipped', message: 'Candidato sem e-mail.' });
    // Revalidate authority and cycle immediately before contacting the provider.
    const current = await jobService.findById(req.params.id, { consistentRead: true });
    await accessService.authorizeJob(req.auth, current, 'enviar');
    if (lifecycle.cycleOf(current) !== body.ciclo) throw Object.assign(new Error('O ciclo mudou.'), { statusCode: 409 });
    return success(res, await sendEmail(message, req.authRequestId), 202);
  } catch (error) { return next(error); }
}
module.exports = { sendNotification };
