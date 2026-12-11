const fs = require('node:fs');
const { plan, parseArgs, run } = require('../../../scripts/plan-responsible-migration.cjs');

const date = '2026-12-11T00:45:20Z';
const person = (sub, currentRole = 'GESTOR') => ({ sub, name: sub, currentRole, active: true, authConfirmed: true, authBanned: false, authAppAccountType: 'COMPANY' });
function fixture() {
  return {
    snapshot: { observedAtUtc: date, company: 'fictional-company', members: [person('hm'), person('recruiter')], iamValidation: { method: 'simulation' },
      existingVacancies: [{ id: 'open', hiringManager: 'recruiter', status: 'Aberto' }, { id: 'closed', hiringManager: 'recruiter', status: 'Encerrada' }] },
    manifest: { empresa: 'fictional-company', dataFotografia: date, propostasPapeis: [{ sub: 'hm', papelProposto: 'GESTOR' }, { sub: 'recruiter', papelProposto: 'RECRUTADOR' }],
      decisoesVagas: [{ vagaId: 'open', hiringManagerProposto: null, recruiterProposto: null }, { vagaId: 'closed', hiringManagerProposto: null, recruiterProposto: null, tratamentoEncerrada: null }] },
  };
}
test('historical incomplete input is deterministic, blocked, and never invents assignments or vacancy metadata', () => {
  const { snapshot, manifest } = fixture(), before = JSON.stringify({ snapshot, manifest });
  const report = plan(snapshot, manifest);
  expect(JSON.stringify(plan(snapshot, manifest))).toBe(JSON.stringify(report));
  expect(JSON.stringify({ snapshot, manifest })).toBe(before);
  expect(report).toMatchObject({ offline: true, executavel: false, publicationReady: false });
  expect(report.pendencias.filter(row => row.codigo === 'INVENTARIO_INCOMPLETO')).toHaveLength(2);
  expect(report.pendencias.filter(row => row.codigo === 'GESTAO_A_DECIDIR')).toHaveLength(2);
  expect(report.observado.vagas[0]).not.toHaveProperty('owner_sub');
  expect(report.proposto.decisoesVagas.every(row => row.hiringManagerProposto === null && row.recruiterProposto === null)).toBe(true);
  expect(report.pendencias.map(row => row.codigo)).toEqual(expect.arrayContaining(['FOTOGRAFIA_HISTORICA', 'CONFIRMACAO_PAPEIS', 'IAM_NAO_COMPROVADO', 'VAGA_ENCERRADA']));
});
test('even complete proposed decisions never authorize execution or publication', () => {
  const { snapshot, manifest } = fixture();
  for (const job of snapshot.existingVacancies) Object.assign(job, { owner_sub: 'recruiter', updatedAt: date, ciclo: 1, versao_responsaveis: 0 });
  for (const decision of manifest.decisoesVagas) Object.assign(decision, { hiringManagerProposto: 'hm', recruiterProposto: 'recruiter', tratamentoEncerrada: 'avaliar_transferencia' });
  manifest.executavel = true; manifest.publicationReady = true;
  const report = plan(snapshot, manifest);
  expect(report.executavel).toBe(false); expect(report.publicationReady).toBe(false);
  expect(report.observado.vagas.find(job => job.id === 'closed').status).toBe('Encerrada');
});
test.each(['', 'not-a-date', '2026-02-30T00:00:00Z', '2026-12-11', undefined])('rejects absent or invalid snapshot date %s', value => {
  const { snapshot, manifest } = fixture(); snapshot.observedAtUtc = value;
  expect(() => plan(snapshot, manifest)).toThrow(/Data/);
});
test('rejects mismatched manifest company and photo date', () => {
  const { snapshot, manifest } = fixture();
  expect(() => plan(snapshot, { ...manifest, empresa: 'another-company' })).toThrow(/Empresa/);
  expect(() => plan(snapshot, { ...manifest, dataFotografia: '2026-12-10T00:45:20Z' })).toThrow(/Data/);
});
test.each(['members', 'existingVacancies'])('rejects duplicate observed IDs in %s', field => {
  const { snapshot, manifest } = fixture(); snapshot[field].push({ ...snapshot[field][0] });
  expect(() => plan(snapshot, manifest)).toThrow(/duplicado/);
});
test.each(['propostasPapeis', 'decisoesVagas'])('rejects duplicate proposed IDs in %s', field => {
  const { snapshot, manifest } = fixture(); manifest[field].push({ ...manifest[field][0] });
  expect(() => plan(snapshot, manifest)).toThrow(/duplicado/);
});
test('rejects unknown member, unknown job, wrong role and inactive destination', () => {
  const { snapshot, manifest } = fixture();
  expect(() => plan(snapshot, { ...manifest, propostasPapeis: [{ sub: 'unknown', papelProposto: 'GESTOR' }] })).toThrow(/desconhecido/);
  expect(() => plan(snapshot, { ...manifest, decisoesVagas: [{ vagaId: 'unknown' }] })).toThrow(/desconhecida/);
  manifest.decisoesVagas[0].hiringManagerProposto = 'unknown'; expect(() => plan(snapshot, manifest)).toThrow(/desconhecido/);
  manifest.decisoesVagas[0].hiringManagerProposto = 'recruiter'; expect(() => plan(snapshot, manifest)).toThrow(/inelegível/);
  manifest.decisoesVagas[0].hiringManagerProposto = 'hm'; snapshot.members[0].active = false; expect(() => plan(snapshot, manifest)).toThrow(/inelegível/);
});
test('closed-vacancy transfer needs explicit future treatment; never reopens the observed vacancy', () => {
  const { snapshot, manifest } = fixture(); manifest.decisoesVagas[1].hiringManagerProposto = 'hm';
  expect(() => plan(snapshot, manifest)).toThrow(/encerrada/);
  manifest.decisoesVagas[1].tratamentoEncerrada = 'avaliar_transferencia';
  expect(plan(snapshot, manifest).executavel).toBe(false);
  expect(snapshot.existingVacancies[1].status).toBe('Encerrada');
});
test('observed company allowlists reject unknown/duplicate IDs and ineligible destinations', () => {
  const { snapshot, manifest } = fixture();
  snapshot.mutationApplied = { hiring_manager_subs: ['hm'], recruiter_subs: ['recruiter'] };
  manifest.decisoesVagas[0].hiringManagerProposto = 'hm';
  expect(plan(snapshot, manifest).observado.listasElegibilidade.hiring_manager_subs).toEqual(['hm']);
  snapshot.mutationApplied.hiring_manager_subs = [];
  expect(() => plan(snapshot, manifest)).toThrow(/inelegível/);
  snapshot.mutationApplied.hiring_manager_subs = ['hm', 'hm'];
  expect(() => plan(snapshot, manifest)).toThrow(/duplicado/);
  snapshot.mutationApplied.hiring_manager_subs = ['unknown'];
  expect(() => plan(snapshot, manifest)).toThrow(/desconhecido/);
});
test.each([['--apply'], ['--snapshot', 'a', '--manifest', 'b', '--apply'], ['--snapshot', 'a', '--unknown', 'b'], ['--snapshot', 'a', '--snapshot', 'b'], []])('rejects unsupported/malformed flags before all reads: %j', (...argv) => {
  const read = jest.fn(); expect(() => run(argv, read)).toThrow(); expect(read).not.toHaveBeenCalled();
});
test.each(['https://example.invalid/a.json', '\\\\server\\share\\snapshot.json', '//server/share/a.json', '\\/server/share/a.json', '/\\server/share/a.json'])('rejects remote paths in either input before reads: %s', file => {
  const read = jest.fn();
  for (const argv of [['--snapshot', file, '--manifest', 'local.json'], ['--snapshot', 'local.json', '--manifest', file]]) {
    expect(() => parseArgs(argv)).toThrow(/locais/);
    expect(() => run(argv, read)).toThrow(/locais/);
    expect(read).not.toHaveBeenCalled();
  }
});
test('run reads exactly two local inputs, does no writes or network work, and preserves inputs', () => {
  const { snapshot, manifest } = fixture();
  const read = jest.fn(file => JSON.stringify(file === 'snapshot.json' ? snapshot : manifest));
  const writes = ['writeFileSync', 'appendFileSync', 'mkdirSync', 'unlinkSync'].map(method => jest.spyOn(fs, method).mockImplementation(() => { throw new Error('Unexpected write'); }));
  const network = jest.spyOn(require('node:https'), 'request').mockImplementation(() => { throw new Error('Unexpected network'); });
  try {
    const report = run(['--snapshot', 'snapshot.json', '--manifest', 'manifest.json'], read);
    expect(report.offline).toBe(true); expect(read).toHaveBeenCalledTimes(2);
    writes.forEach(write => expect(write).not.toHaveBeenCalled()); expect(network).not.toHaveBeenCalled();
    expect(parseArgs(['--manifest', 'b.json', '--snapshot', 'a.json'])).toEqual({ '--manifest': 'b.json', '--snapshot': 'a.json' });
  } finally { writes.forEach(write => write.mockRestore()); network.mockRestore(); }
});
