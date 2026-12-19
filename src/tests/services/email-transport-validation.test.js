jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));
jest.mock('../../config/email', () => ({ getEmailConfig: jest.fn(), unavailable: message => Object.assign(new Error(message), { statusCode: 503 }) }));
jest.mock('../../harness/config', () => ({ isLocalHarness: jest.fn(() => false) }));
jest.mock('../../utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn() } }));
const nodemailer = require('nodemailer');
const { getEmailConfig } = require('../../config/email');
const { isLocalHarness } = require('../../harness/config');
const { sendEmail } = require('../../services/emailService');
const { validateMessage } = require('../../controllers/emailController');
let transport;
beforeEach(() => {
  jest.clearAllMocks();
  isLocalHarness.mockReturnValue(false);
  getEmailConfig.mockReturnValue({ from: 'fictional-sender@example.com', transport: { mockOnly: true } });
  transport = { sendMail: jest.fn(async message => ({ accepted: [message.to], rejected: [], messageId: `fictional-${message.to}` })), close: jest.fn() };
  nodemailer.createTransport.mockReturnValue(transport);
});

test('real emailService reaches only mocked Nodemailer with one To per message and no CC/BCC/envelope', async () => {
  const recipients = Array.from({ length: 6 }, (_, index) => `fictional-${index}@example.com`);
  for (const to of recipients) await expect(sendEmail(validateMessage({ to, subject: 'Validação fictícia', text: 'Mensagem individual fictícia.' }), 'fictional-request')).resolves.toMatchObject({ status: 'accepted' });
  expect(transport.sendMail).toHaveBeenCalledTimes(6);
  transport.sendMail.mock.calls.forEach(([message], index) => {
    expect(message.to).toBe(recipients[index]); expect(typeof message.to).toBe('string');
    expect(Object.keys(message).sort()).toEqual(['from', 'to', 'subject', 'text', 'html'].sort());
    for (const key of ['cc', 'bcc', 'envelope', 'headers', 'attachments']) expect(message).not.toHaveProperty(key);
  });
  expect(transport.close).toHaveBeenCalledTimes(6);
});
test.each([{ to: ['a@example.com', 'b@example.com'] }, { to: 'a@example.com,b@example.com' }, { to: 'a@example.com', cc: 'b@example.com' }, { to: 'a@example.com', bcc: 'b@example.com' }])('controller validation rejects multiple or hidden recipients before the transport: %j', input => {
  expect(() => validateMessage({ subject: 'Fictício', text: 'Fictício', ...input })).toThrow();
  expect(nodemailer.createTransport).not.toHaveBeenCalled(); expect(transport.sendMail).not.toHaveBeenCalled();
});
test.each([['ETIMEDOUT', 504], ['EACCES', 502]])('real service makes no retry after mocked transport error %s', async (code, statusCode) => {
  transport.sendMail.mockRejectedValue(Object.assign(new Error('Fictional transport failure'), { code }));
  await expect(sendEmail(validateMessage({ to: 'fictional@example.com', subject: 'Fictício', text: 'Fictício' }), 'fictional-request')).rejects.toMatchObject({ statusCode });
  expect(transport.sendMail).toHaveBeenCalledTimes(1); expect(transport.close).toHaveBeenCalledTimes(1);
});
test('local harness still refuses SMTP before even constructing the mocked transport', async () => {
  isLocalHarness.mockReturnValue(true);
  await expect(sendEmail({ to: 'fictional@example.com', subject: 'Fictício', text: 'Fictício' }, 'fictional-request')).rejects.toMatchObject({ statusCode: 503 });
  expect(getEmailConfig).not.toHaveBeenCalled(); expect(nodemailer.createTransport).not.toHaveBeenCalled(); expect(transport.sendMail).not.toHaveBeenCalled();
});
