jest.mock('@aws-sdk/client-sts', () => ({ STSClient: jest.fn(() => { throw new Error('Unexpected STS initialization'); }) }));
jest.mock('@aws-sdk/client-dynamodb', () => ({ DynamoDBClient: jest.fn(() => { throw new Error('Unexpected DynamoDB initialization'); }) }));
const e = require('../../../scripts/execute-responsible-migration.cjs');
const S = value => ({ S: value }), N = value => ({ N: String(value) });
const account = '111122223333', region = 'us-east-1', operation = 'fictional-rollout-001';
const arn = `arn:aws:iam::${account}:user/fictional-operator`, at = '2026-12-11T01:31:37.346Z';
const lockEvidence = { lockGuardVerified: true, windowConfirmed: true, backendGuardArtifactSha256: 'a'.repeat(64) };
const releaseEvidence = { apiCompatible: true, frontCompatible: true, apiArtifactSha256: 'b'.repeat(64), frontArtifactSha256: 'c'.repeat(64) };
const abortEvidence = { originalStateApiCompatible: true, originalStateFrontCompatible: true, originalStateApiArtifactSha256: 'd'.repeat(64), originalStateFrontArtifactSha256: 'e'.repeat(64) };
function fixture() {
  const subs = ['hm','lucas','joao','italo'];
  const company = { table: 'operational', key: { pk: S('EMPRESA#fictional') }, item: { pk: S('EMPRESA#fictional'), situacao: S('ATIVA'), hiring_manager_subs: { L: [S('hm')] }, recruiter_subs: { L: ['italo','joao','lucas'].map(S) } } };
  const members = subs.map(sub => ({ table: 'operational', key: { pk: S(`MEMBRO#${sub}`) }, item: { pk: S(`MEMBRO#${sub}`), sub: S(sub), nome: S(`Fictional ${sub}`), empresa_id: S('fictional'), papel: S('GESTOR'), situacao: S('ATIVO') } }));
  const jobs = ['j1','j2','j3','j4'].map((id, i) => ({ table: 'jobs', key: { guid_id: S(id) }, item: { guid_id: S(id), entityType: S('job'), empresa_id: S('fictional'), owner_sub: S(i === 3 ? 'hm' : 'lucas'), gestor_responsavel_sub: S(i === 3 ? 'hm' : 'lucas'), status: S(i === 2 ? 'Encerrada' : 'Aberto'), updatedAt: S('previous'), ...(i === 2 ? { ciclo_atual: N(3), encerrada_em: S('historical') } : {}) } }));
  const snapshot = { schemaVersion: 1, capturedAtUtc: at, identity: { accountId: account, region, callerArn: arn }, tables: { operational: 'EmpresasOperacionais', jobs: 'Vagas' }, records: [company,...members,...jobs], inventory: { companyId: 'fictional', jobIds: ['j1','j2','j3','j4'], complete: false, method: 'TransactGetItems-known-records' } };
  const manifest = { empresa: 'fictional', propostasPapeis: subs.map(sub => ({ sub, papelProposto: sub === 'hm' ? 'GESTOR' : 'RECRUTADOR' })), decisoesVagas: jobs.map(j => ({ vagaId: j.item.guid_id.S, hiringManagerProposto: 'hm', recruiterProposto: 'lucas', preservarStatus: true })) };
  const pkg = e.stage(snapshot, manifest, operation);
  return { snapshot, manifest, pkg, options: { operation, hash: pkg.hash, account, region, acknowledge: operation } };
}
function memory(pkg) {
  const key = (table, value) => e.canonical([table, value]);
  let data = new Map(pkg.snapshot.records.map(r => [key(pkg.snapshot.tables[r.table], r.key), structuredClone(r.item)]));
  const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'TransactionCanceledException' });
  const io = { now: () => at, identity: jest.fn(async () => ({ Account: account, Arn: arn })),
    read: (table, value) => structuredClone(data.get(key(table, value))), set: (table, value, item) => data.set(key(table, value), structuredClone(item)), failNext: null, timeoutAfterWrite: false,
    call: jest.fn(async (name, input) => {
      if (io.failNext?.name === name) { const error = io.failNext.error; io.failNext = null; throw error; }
      if (name === 'TransactGetItems') return { Responses: input.TransactItems.map(({ Get }) => ({ Item: io.read(Get.TableName, Get.Key) })) };
      if (name === 'GetItem') return { Item: io.read(input.TableName, input.Key) };
      if (name === 'Scan') { const items = [...data].filter(([k]) => JSON.parse(k)[0] === input.TableName).map(([,v]) => v); return input.ExclusiveStartKey ? { Items: items.slice(2) } : { Items: items.slice(0,2), LastEvaluatedKey: { guid_id: S('page1') } }; }
      if (name !== 'TransactWriteItems') throw new Error('Unexpected operation');
      const requests = input.TransactItems, keys = requests.map(request => { const r = request.Update || request.Put || request.ConditionCheck; return key(r.TableName, r.Key || { pk: r.Item.pk }); });
      if (new Set(keys).size !== keys.length) throw new Error('Duplicate transaction keys');
      for (const request of requests) {
        const r = request.Update || request.Put || request.ConditionCheck, item = data.get(key(r.TableName, r.Key || { pk: r.Item.pk }));
        if (request.Put && item) throw cancelled();
        for (const [alias, field] of Object.entries(r.ExpressionAttributeNames || {})) if (alias.startsWith('#c') && e.canonical(item?.[field]) !== e.canonical(r.ExpressionAttributeValues[alias.replace('#',':')])) throw cancelled();
      }
      const next = new Map(data);
      for (const request of requests) {
        if (request.Put) { const r = request.Put; next.set(key(r.TableName, { pk: r.Item.pk }), structuredClone(r.Item)); }
        if (request.Update) { const r = request.Update, id = key(r.TableName, r.Key), item = structuredClone(next.get(id));
          for (const match of r.UpdateExpression.matchAll(/(#u\d+) = (:u\d+)/g)) item[r.ExpressionAttributeNames[match[1]]] = r.ExpressionAttributeValues[match[2]];
          const remove = r.UpdateExpression.split('REMOVE ')[1]; if (remove) remove.split(', ').forEach(alias => delete item[r.ExpressionAttributeNames[alias]]); next.set(id,item);
        }
      }
      data = next;
      if (io.timeoutAfterWrite) { io.timeoutAfterWrite = false; throw Object.assign(new Error('Timeout'), { name: 'TimeoutError' }); }
      return {};
    }),
  };
  return io;
}
const company = io => io.read('EmpresasOperacionais', { pk: S('EMPRESA#fictional') });
const job = (io,id='j3') => io.read('Vagas', { guid_id: S(id) });
async function locked() { const f = fixture(), io = memory(f.pkg); await e.operate('lock', f.pkg, f.options, io, lockEvidence); return { ...f, io }; }
test('stage deterministic RAW backup remains non executable with incomplete total inventory', () => { const f = fixture(); expect(e.stage(f.snapshot,f.manifest,operation)).toEqual(f.pkg); expect(f.pkg).toMatchObject({ executavel: false, requiresLockedInventory: true }); expect(f.pkg.snapshot.records).toHaveLength(9); });
test('stage rejects missing metadata, duplicates, allowlist drift and inventory mismatch', () => {
  for (const mutate of [f => delete f.snapshot.records[5].item.owner_sub, f => { f.snapshot.records[8]=f.snapshot.records[7]; }, f => f.snapshot.inventory.jobIds.push('fifth'), f => { f.snapshot.records[0].item.hiring_manager_subs={ L:[S('joao')] }; }]) { const f=fixture();mutate(f);expect(() => e.stage(f.snapshot,f.manifest,operation)).toThrow(); }
});
test.each(['account','region','hash','operation','acknowledge'])('wrong %s rejects before identity/read', async field => { const f=fixture(),io=memory(f.pkg);await expect(e.operate('lock',f.pkg,{...f.options,[field]:'wrong'},io,lockEvidence)).rejects.toThrow();expect(io.identity).not.toHaveBeenCalled();expect(io.call).not.toHaveBeenCalled(); });
test('tampered redundant package fields and mismatched live identity reject', async () => { const f=fixture(),io=memory(f.pkg),pkg=structuredClone(f.pkg);pkg.hm='joao';await expect(e.operate('lock',pkg,f.options,io,lockEvidence)).rejects.toThrow();io.identity.mockResolvedValue({Account:'999999999999',Arn:arn});await expect(e.operate('lock',f.pkg,f.options,io,lockEvidence)).rejects.toThrow(/Identidade/);expect(io.call).not.toHaveBeenCalled(); });
test('lock requires guard/window evidence, preserves records, and repeats without changing them', async () => { const f=fixture(),io=memory(f.pkg);await expect(e.operate('lock',f.pkg,f.options,io)).rejects.toThrow(/guard/);await e.operate('lock',f.pkg,f.options,io,lockEvidence);expect(company(io).situacao).toEqual(S('MIGRANDO'));expect(job(io).status).toEqual(S('Encerrada'));expect(io.read('EmpresasOperacionais',{pk:S('MEMBRO#lucas')}).papel).toEqual(S('GESTOR'));expect((await e.operate('lock',f.pkg,f.options,io,lockEvidence)).outcome).toBe('already-locked'); });
test('apply writes exactly14 unique items, preserves closed status/cycle/owner and increments absent version', async () => {
  const f=await locked();expect(e.buildApply(f.pkg,company(f.io),arn).actions).toHaveLength(14);await e.operate('apply',f.pkg,f.options,f.io);
  expect(job(f.io)).toMatchObject({status:S('Encerrada'),ciclo_atual:N(3),owner_sub:S('lucas'),gestor_responsavel_sub:S('hm'),recrutador_responsavel_sub:S('lucas'),versao_responsaveis:N(1)});
  expect(company(f.io).situacao).toEqual(S('MIGRANDO'));for(const sub of ['lucas','joao','italo'])expect(f.io.read('EmpresasOperacionais',{pk:S(`MEMBRO#${sub}`)}).papel).toEqual(S('RECRUTADOR'));
  const writes=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;expect((await e.operate('apply',f.pkg,f.options,f.io)).repeated).toBe(true);expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(writes);
});
test('fifth vacancy on a later scan page blocks without changes', async()=>{const f=await locked();f.io.set('Vagas',{guid_id:S('j5')},{...job(f.io),guid_id:S('j5')});await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/Inventário total/);expect(job(f.io).versao_responsaveis).toBeUndefined();});
test.each(['other-company',null])('an extra vacancy with affected owner and unrelated HM blocks even with company %s',async empresa=>{
  const f=await locked(),extra={...job(f.io),guid_id:S('j5'),owner_sub:S('lucas'),gestor_responsavel_sub:S('outside-hm')};
  if(empresa===null)delete extra.empresa_id;else extra.empresa_id=S(empresa);
  f.io.set('Vagas',{guid_id:S('j5')},extra);
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/Inventário total/);
  expect(job(f.io).versao_responsaveis).toBeUndefined();
  expect(company(f.io).migration_phase).toEqual(S('LOCKED'));
  expect(f.io.read('EmpresasOperacionais',{pk:S('MEMBRO#lucas')}).papel).toEqual(S('GESTOR'));
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(1);
});
test('concurrency, IAM denial and atomic cancellation fail closed without retries/partial writes',async()=>{
  const f=await locked();f.io.set('Vagas',{guid_id:S('j1')},{...job(f.io,'j1'),updatedAt:S('later')});await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/Concorrência/);
  for(const name of ['AccessDeniedException','TransactionCanceledException']){const n=await locked();n.io.failNext={name:'TransactWriteItems',error:Object.assign(new Error(name),{name})};await expect(e.operate('apply',n.pkg,n.options,n.io)).rejects.toThrow(name);expect(job(n.io).versao_responsaveis).toBeUndefined();expect(company(n.io).migration_phase).toEqual(S('LOCKED'));expect(n.io.call.mock.calls.filter(([cmd])=>cmd==='TransactWriteItems')).toHaveLength(2);}
});
test('timeout resolves applied journal, or returns UNKNOWN with no retry when journal missing',async()=>{const f=await locked();f.io.timeoutAfterWrite=true;expect((await e.operate('apply',f.pkg,f.options,f.io)).outcome).toBe('apply');const n=await locked();n.io.failNext={name:'TransactWriteItems',error:Object.assign(new Error('Timeout'),{name:'TimeoutError'})};expect(await e.operate('apply',n.pkg,n.options,n.io)).toMatchObject({outcome:'UNKNOWN',requiresReview:true});expect(job(n.io).versao_responsaveis).toBeUndefined();});
test('release needs verify and artifact evidence; valid verify/release lifts lock',async()=>{const f=await locked();await expect(e.operate('release',f.pkg,f.options,f.io,releaseEvidence)).rejects.toThrow();await e.operate('apply',f.pkg,f.options,f.io);await expect(e.operate('release',f.pkg,f.options,f.io,releaseEvidence)).rejects.toThrow();await e.operate('verify',f.pkg,f.options,f.io);await expect(e.operate('release',f.pkg,f.options,f.io)).rejects.toThrow(/evidências/);expect((await e.operate('release',f.pkg,f.options,f.io,releaseEvidence)).outcome).toBe('RELEASED');expect(company(f.io).situacao).toEqual(S('ATIVA'));});
test('verify detects missing audit; release refuses writes after verification',async()=>{const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);f.io.set('EmpresasOperacionais',{pk:S('ATRIBUICAO#j3#1')},{pk:S('ATRIBUICAO#j3#1')});await expect(e.operate('verify',f.pkg,f.options,f.io)).rejects.toThrow(/Evento/);const n=await locked();await e.operate('apply',n.pkg,n.options,n.io);await e.operate('verify',n.pkg,n.options,n.io);n.io.set('Vagas',{guid_id:S('j3')},{...job(n.io),updatedAt:S('later')});await expect(e.operate('release',n.pkg,n.options,n.io,releaseEvidence)).rejects.toThrow(/Estado mudou/);});
test('rollback adds compensation audit/version without erasing history or reopening; requires verify/release',async()=>{const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);await e.operate('rollback',f.pkg,f.options,f.io);expect(job(f.io)).toMatchObject({status:S('Encerrada'),owner_sub:S('lucas'),gestor_responsavel_sub:S('lucas'),versao_responsaveis:N(2)});expect(job(f.io).recrutador_responsavel_sub).toBeUndefined();expect(f.io.read('EmpresasOperacionais',{pk:S('ATRIBUICAO#j3#1')})).toBeDefined();expect(f.io.read('EmpresasOperacionais',{pk:S('ATRIBUICAO#j3#2')}).tipo).toEqual(S('COMPENSACAO_ADMINISTRATIVA'));expect(company(f.io).situacao).toEqual(S('MIGRANDO'));await expect(e.operate('release',f.pkg,f.options,f.io,releaseEvidence)).rejects.toThrow();await e.operate('verify',f.pkg,f.options,f.io);expect((await e.operate('release',f.pkg,f.options,f.io,abortEvidence)).outcome).toBe('RELEASED_ROLLBACK');});
test('rollback refuses concurrent edits instead of overwriting',async()=>{const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);f.io.set('Vagas',{guid_id:S('j3')},{...job(f.io),titulo:S('later')});await expect(e.operate('rollback',f.pkg,f.options,f.io)).rejects.toThrow(/Rollback bloqueado/);expect(job(f.io).titulo).toEqual(S('later'));});
test('audit records apply and compensation action times, rather than reusing historical photo or lock time',async()=>{const f=await locked();f.io.now=()=> '2026-12-12T01:00:00.000Z';await e.operate('apply',f.pkg,f.options,f.io);expect(f.io.read('EmpresasOperacionais',{pk:S('ATRIBUICAO#j3#1')}).data).toEqual(S('2026-12-12T01:00:00.000Z'));f.io.now=()=> '2026-12-12T02:00:00.000Z';await e.operate('rollback',f.pkg,f.options,f.io);expect(f.io.read('EmpresasOperacionais',{pk:S('ATRIBUICAO#j3#2')}).data).toEqual(S('2026-12-12T02:00:00.000Z'));});
test.each([[],['--apply'],['stage','--apply','yes'],['review','--package','//server/a'],['apply','--package','a','--hash','b','--operation',operation,'--account',account,'--region',region]])('CLI rejects malformed/implicit action: %j',(...argv)=>{expect(()=>e.parse(argv)).toThrow();});
test('invalid CLI is rejected before file access',async()=>{const spy=jest.spyOn(require('node:fs'),'readFileSync');try{await expect(e.main(['--apply'])).rejects.toThrow();expect(spy).not.toHaveBeenCalled();}finally{spy.mockRestore();}});
test('stage/review CLI only read/write local artifacts and never initialize SDK/providers',async()=>{
  const f=fixture(),fs=require('node:fs'),outputs=new Map();
  const read=jest.spyOn(fs,'readFileSync').mockImplementation(path=>path==='snapshot.json'?JSON.stringify(f.snapshot):path==='manifest.json'?JSON.stringify(f.manifest):outputs.get(path));
  const write=jest.spyOn(fs,'writeFileSync').mockImplementation((path,value,options)=>{expect(options.flag).toBe('wx');outputs.set(path,value);});
  const exists=jest.spyOn(fs,'existsSync').mockReturnValue(false);
  try{
    const result=await e.main(['stage','--snapshot','snapshot.json','--manifest','manifest.json','--operation',operation,'--account',account,'--region',region,'--out','package.json']);
    expect(result).toMatchObject({offline:true,executavel:false});expect(write).toHaveBeenCalledTimes(3);
    const review=await e.main(['review','--package','package.json','--hash',result.hash,'--operation',operation,'--account',account,'--region',region]);
    expect(review).toMatchObject({offline:true,executavel:false,applyTransactionItems:14});
    expect(require('@aws-sdk/client-sts').STSClient).not.toHaveBeenCalled();expect(require('@aws-sdk/client-dynamodb').DynamoDBClient).not.toHaveBeenCalled();
  }finally{read.mockRestore();write.mockRestore();exists.mockRestore();}
});
test('a write racing after inventory scan is rejected atomically by item conditions',async()=>{
  const f=await locked(),original=f.io.call;
  f.io.call=jest.fn(async(name,input)=>{if(name==='TransactWriteItems')f.io.set('Vagas',{guid_id:S('j2')},{...job(f.io,'j2'),updatedAt:S('racing')});return original(name,input);});
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toMatchObject({name:'TransactionCanceledException'});
  expect(job(f.io,'j1').versao_responsaveis).toBeUndefined();expect(f.io.read('EmpresasOperacionais',{pk:S('MEMBRO#lucas')}).papel).toEqual(S('GESTOR'));
});
test('remote journal cannot be reused with a different reviewed package hash',async()=>{
  const f=await locked();f.io.set('EmpresasOperacionais',{pk:S(`MIGRACAO_RESPONSAVEIS#${operation}`)},{pk:S(`MIGRACAO_RESPONSAVEIS#${operation}`),packageHash:S('other'),phase:S('APPLIED')});
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/outro pacote/);expect(job(f.io).versao_responsaveis).toBeUndefined();
});
test.each(['hiring_manager_subs','recruiter_subs','nome','unexpected_admin_field'])('company drift in %s after lock blocks apply before writing',async field=>{
  const f=await locked(),current=company(f.io);current[field]=field.endsWith('_subs')?{L:[S('outside')]}:S('changed');
  f.io.set('EmpresasOperacionais',{pk:S('EMPRESA#fictional')},current);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/Configuração da empresa mudou/);
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);expect(job(f.io).versao_responsaveis).toBeUndefined();
});
test.each(['verify','release','rollback'])('company allowlist drift after apply blocks %s before any write',async command=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);if(command==='release')await e.operate('verify',f.pkg,f.options,f.io);
  const current=company(f.io);current.recruiter_subs={L:[S('outside')]};f.io.set('EmpresasOperacionais',{pk:S('EMPRESA#fictional')},current);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate(command,f.pkg,f.options,f.io,releaseEvidence)).rejects.toThrow(/Configuração da empresa mudou/);
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);expect(job(f.io).versao_responsaveis).toEqual(N(1));
});
test.each(['migration_started_at','migration_operator'])('excluded lock marker %s is still validated by assertLock',async field=>{
  const f=await locked(),current=company(f.io);current[field]=S('invalid');f.io.set('EmpresasOperacionais',{pk:S('EMPRESA#fictional')},current);
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/Marcadores/);expect(job(f.io).versao_responsaveis).toBeUndefined();
});
test('abort is ten unique keys, no Scan, preserves all eight records and audits backup/operator/time',async()=>{
  const f=await locked(),before=[...f.pkg.members,...f.pkg.jobs].map(record=>f.io.read(f.pkg.snapshot.tables[record.table],record.key));
  f.io.call.mockClear();await e.operate('abort',f.pkg,f.options,f.io,abortEvidence);
  expect(f.io.call.mock.calls.some(([name])=>name==='Scan')).toBe(false);
  const writes=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems');expect(writes).toHaveLength(1);
  expect(writes[0][1].TransactItems).toHaveLength(10);expect(writes[0][1].TransactItems.filter(item=>item.ConditionCheck)).toHaveLength(8);
  expect([...f.pkg.members,...f.pkg.jobs].map(record=>f.io.read(f.pkg.snapshot.tables[record.table],record.key))).toEqual(before);
  expect(company(f.io)).toMatchObject({situacao:S('ATIVA'),migration_phase:S('ABORTED')});
  const journal=f.io.read('EmpresasOperacionais',{pk:S(`MIGRACAO_RESPONSAVEIS#${operation}`)});
  expect(journal).toMatchObject({phase:S('ABORTED'),operator:S(arn),abortedAt:S(at),operationId:S(operation),packageHash:S(f.pkg.hash),snapshotSha256:S(e.hash(f.pkg.snapshot))});
  expect(journal.backupSha256.S).toMatch(/^[a-f0-9]{64}$/);
  const count=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  expect(await e.operate('abort',f.pkg,f.options,f.io)).toMatchObject({outcome:'ABORTED',repeated:true});
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(count);
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow(/abortada/);
});
test('Scan denial during pre-apply does not prevent abort, and an extra vacancy stays untouched',async()=>{
  const f=await locked();f.io.failNext={name:'Scan',error:Object.assign(new Error('Denied'),{name:'AccessDeniedException'})};
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toThrow('Denied');
  const extra={...job(f.io),guid_id:S('j5')};f.io.set('Vagas',{guid_id:S('j5')},extra);
  f.io.call.mockClear();await e.operate('abort',f.pkg,f.options,f.io,abortEvidence);
  expect(f.io.call.mock.calls.some(([name])=>name==='Scan')).toBe(false);expect(f.io.read('Vagas',{guid_id:S('j5')})).toEqual(extra);
  expect(job(f.io).versao_responsaveis).toBeUndefined();expect(company(f.io).situacao).toEqual(S('ATIVA'));
});
test.each(['APPLIED','VERIFIED','RELEASED','ROLLED_BACK'])('abort refuses application phase %s',async phase=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);
  if(['VERIFIED','RELEASED'].includes(phase))await e.operate('verify',f.pkg,f.options,f.io);
  if(phase==='RELEASED')await e.operate('release',f.pkg,f.options,f.io,releaseEvidence);
  if(phase==='ROLLED_BACK')await e.operate('rollback',f.pkg,f.options,f.io);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('abort',f.pkg,f.options,f.io,abortEvidence)).rejects.toThrow();expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);
});
test.each(['member','job','company'])('abort refuses %s drift without any write',async kind=>{
  const f=await locked();
  if(kind==='member'){const key={pk:S('MEMBRO#joao')};f.io.set('EmpresasOperacionais',key,{...f.io.read('EmpresasOperacionais',key),updatedAt:S('later')});}
  if(kind==='job')f.io.set('Vagas',{guid_id:S('j1')},{...job(f.io,'j1'),updatedAt:S('later')});
  if(kind==='company')f.io.set('EmpresasOperacionais',{pk:S('EMPRESA#fictional')},{...company(f.io),recruiter_subs:{L:[S('other')]}});
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('abort',f.pkg,f.options,f.io,abortEvidence)).rejects.toThrow();expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);expect(company(f.io).situacao).toEqual(S('MIGRANDO'));
});
test('abort resolves timeout from ABORTED journal, otherwise UNKNOWN without retry',async()=>{
  const f=await locked();f.io.timeoutAfterWrite=true;expect((await e.operate('abort',f.pkg,f.options,f.io,abortEvidence)).outcome).toBe('abort');expect(company(f.io).situacao).toEqual(S('ATIVA'));
  const n=await locked();n.io.failNext={name:'TransactWriteItems',error:Object.assign(new Error('Timeout'),{name:'TimeoutError'})};
  expect(await e.operate('abort',n.pkg,n.options,n.io,abortEvidence)).toMatchObject({outcome:'UNKNOWN',requiresReview:true});expect(company(n.io).situacao).toEqual(S('MIGRANDO'));expect(job(n.io).versao_responsaveis).toBeUndefined();
});
test.each(['account','region','hash','operation','acknowledge'])('abort enforces %s guard before any remote call',async field=>{
  const f=fixture(),io=memory(f.pkg);await expect(e.operate('abort',f.pkg,{...f.options,[field]:'wrong'},io)).rejects.toThrow();expect(io.identity).not.toHaveBeenCalled();expect(io.call).not.toHaveBeenCalled();
});
test('abort repetition refuses record drift instead of reporting stale idempotent success',async()=>{
  const f=await locked();await e.operate('abort',f.pkg,f.options,f.io,abortEvidence);f.io.set('Vagas',{guid_id:S('j1')},{...job(f.io,'j1'),titulo:S('later')});
  await expect(e.operate('abort',f.pkg,f.options,f.io,abortEvidence)).rejects.toThrow(/Abort bloqueado/);
});
test('an abort racing with a member edit cancels all ten items without unlocking',async()=>{
  const f=await locked(),original=f.io.call;
  f.io.call=jest.fn(async(name,input)=>{if(name==='TransactWriteItems'){const key={pk:S('MEMBRO#joao')};f.io.set('EmpresasOperacionais',key,{...f.io.read('EmpresasOperacionais',key),updatedAt:S('racing')});}return original(name,input);});
  await expect(e.operate('abort',f.pkg,f.options,f.io,abortEvidence)).rejects.toMatchObject({name:'TransactionCanceledException'});
  expect(company(f.io).situacao).toEqual(S('MIGRANDO'));expect(f.io.read('EmpresasOperacionais',{pk:S(`MIGRACAO_RESPONSAVEIS#${operation}`)})).toBeUndefined();expect(job(f.io).versao_responsaveis).toBeUndefined();
});
test('abort CLI has explicit remote acknowledgement and accepts no default operation',()=>{
  expect(e.parse(['abort','--package','package.json','--hash','hash','--operation',operation,'--account',account,'--region',region,'--acknowledge',operation]).command).toBe('abort');
  expect(()=>e.parse(['abort','--package','package.json','--hash','hash','--operation',operation,'--account',account,'--region',region])).toThrow(/acknowledge/);
});
test.each([undefined,releaseEvidence,{...abortEvidence,originalStateApiCompatible:false},{...abortEvidence,originalStateFrontCompatible:false},{...abortEvidence,originalStateApiArtifactSha256:'invalid'},{...abortEvidence,originalStateFrontArtifactSha256:'invalid'}])('abort refuses missing or incompatible ORIGINAL-state artifact evidence',async evidence=>{
  const f=await locked(),before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('abort',f.pkg,f.options,f.io,evidence)).rejects.toThrow(/papéis originais/);
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);expect(company(f.io).situacao).toEqual(S('MIGRANDO'));
});
test('abort timeout with unavailable journal stays UNKNOWN without retry or IAM escalation',async()=>{
  const f=await locked(),original=f.io.call;let failed=false;
  f.io.call=jest.fn(async(name,input)=>{if(name==='TransactWriteItems'){failed=true;throw Object.assign(new Error('Timeout'),{name:'TimeoutError'});}if(failed&&name==='GetItem')throw Object.assign(new Error('Denied'),{name:'AccessDeniedException'});return original(name,input);});
  expect(await e.operate('abort',f.pkg,f.options,f.io,abortEvidence)).toMatchObject({outcome:'UNKNOWN',requiresReview:true,journalUnavailable:true});
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(1);expect(company(f.io).situacao).toEqual(S('MIGRANDO'));
});
test.each([undefined,releaseEvidence,{...abortEvidence,originalStateApiCompatible:false},{...abortEvidence,originalStateFrontCompatible:false},{...abortEvidence,originalStateApiArtifactSha256:'invalid'},{...abortEvidence,originalStateFrontArtifactSha256:'invalid'}])('release after rollback rejects missing/wrong ORIGINAL-state artifact evidence',async evidence=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);await e.operate('rollback',f.pkg,f.options,f.io);await e.operate('verify',f.pkg,f.options,f.io);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('release',f.pkg,f.options,f.io,evidence)).rejects.toThrow(/papéis originais/);
  expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);expect(company(f.io)).toMatchObject({situacao:S('MIGRANDO'),migration_phase:S('VERIFIED_ROLLBACK')});
});
test('rollback release records ORIGINAL evidence and repeats without an attestation or any write',async()=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);await e.operate('rollback',f.pkg,f.options,f.io);await e.operate('verify',f.pkg,f.options,f.io);
  expect((await e.operate('release',f.pkg,f.options,f.io,abortEvidence)).outcome).toBe('RELEASED_ROLLBACK');
  const journal=f.io.read('EmpresasOperacionais',{pk:S(`MIGRACAO_RESPONSAVEIS#${operation}`)});
  expect(journal.evidenceState).toEqual(S('ORIGINAL'));expect(e.decode(journal.rolloutEvidence)).toEqual(abortEvidence);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  expect(await e.operate('release',f.pkg,f.options,f.io)).toMatchObject({outcome:'RELEASED_ROLLBACK',repeated:true});expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);
});
test.each([false,true])('release requires exact journal/company phase equality, rollback=%s',async rollback=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);if(rollback)await e.operate('rollback',f.pkg,f.options,f.io);await e.operate('verify',f.pkg,f.options,f.io);
  const current=company(f.io);current.migration_phase=S(rollback?'VERIFIED':'VERIFIED_ROLLBACK');f.io.set('EmpresasOperacionais',{pk:S('EMPRESA#fictional')},current);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('release',f.pkg,f.options,f.io,rollback?abortEvidence:releaseEvidence)).rejects.toThrow(/Fases/);expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);
});
test.each(['migration_phase','migration_hash','situacao'])('repeated rollback release rejects inconsistent company %s without writing',async field=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);await e.operate('rollback',f.pkg,f.options,f.io);await e.operate('verify',f.pkg,f.options,f.io);await e.operate('release',f.pkg,f.options,f.io,abortEvidence);
  const current=company(f.io);current[field]=S(field==='migration_phase'?'RELEASED':field==='situacao'?'MIGRANDO':'wrong');f.io.set('EmpresasOperacionais',{pk:S('EMPRESA#fictional')},current);
  const before=f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems').length;
  await expect(e.operate('release',f.pkg,f.options,f.io)).rejects.toThrow();expect(f.io.call.mock.calls.filter(([name])=>name==='TransactWriteItems')).toHaveLength(before);
});
test('normal migration release records MIGRATED evidence, not original-state recovery evidence',async()=>{
  const f=await locked();await e.operate('apply',f.pkg,f.options,f.io);await e.operate('verify',f.pkg,f.options,f.io);
  await expect(e.operate('release',f.pkg,f.options,f.io,abortEvidence)).rejects.toThrow(/evidências/);
  await e.operate('release',f.pkg,f.options,f.io,releaseEvidence);const journal=f.io.read('EmpresasOperacionais',{pk:S(`MIGRACAO_RESPONSAVEIS#${operation}`)});
  expect(journal.evidenceState).toEqual(S('MIGRATED'));expect(e.decode(journal.rolloutEvidence)).toEqual(releaseEvidence);
});
test('a legacy cycle inserted after inventory scan is guarded as absent and cancels apply',async()=>{
  const f=await locked(),original=f.io.call;
  f.io.call=jest.fn(async(name,input)=>{if(name==='TransactWriteItems')f.io.set('Vagas',{guid_id:S('j2')},{...job(f.io,'j2'),ciclo_atual:N(2)});return original(name,input);});
  await expect(e.operate('apply',f.pkg,f.options,f.io)).rejects.toMatchObject({name:'TransactionCanceledException'});
  expect(job(f.io,'j1').versao_responsaveis).toBeUndefined();expect(job(f.io,'j2').ciclo_atual).toEqual(N(2));
});
