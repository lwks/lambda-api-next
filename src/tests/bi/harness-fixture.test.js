const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('adds the opt-in BI fixture to a new database and leaves an existing seed intact', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-bi-seed-'));
  const database = path.join(directory, 'database.json');
  const previousDirectory = process.env.HARNESS_DATA_DIR;
  process.env.HARNESS_DATA_DIR = directory;
  try {
    jest.isolateModules(() => {
      const { seed, save, read } = require('../../harness/store');
      const original = seed();
      expect(original.profile).toEqual([]);
      const initialized = read({ includeBi: true });
      expect(initialized.candidate).toEqual(original.candidate);
      expect(initialized.profile).toEqual([expect.objectContaining({
        candidato_sub: '33333333-3333-4333-8333-333333333333',
        nome: 'Helena BI Local',
        hardSkillsProfissionais: ['SQL de demonstração'],
        cv: { filename: 'curriculo-bi-ficticio.pdf', contentType: 'application/pdf' },
      })]);
      const existing = { ...original, profile: [{ candidato_sub: 'candidate', nome: 'Perfil anterior' }] };
      save(existing);
      const contents = fs.readFileSync(database, 'utf8');
      expect(read({ includeBi: true })).toEqual(existing);
      expect(fs.readFileSync(database, 'utf8')).toBe(contents);
    });
  } finally {
    if (previousDirectory === undefined) delete process.env.HARNESS_DATA_DIR;
    else process.env.HARNESS_DATA_DIR = previousDirectory;
    for (const filename of ['database.json', 'database.json.tmp']) {
      const target = path.join(directory, filename);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    fs.rmdirSync(directory);
  }
});
