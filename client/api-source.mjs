// API-datakilde: alt hentes fra og lagres på server. Ingenting skrives til sessionStorage eller localStorage.
// Tilgang avgjøres av serveren. Det klienten skjuler er bare brukerstøtte.
const API = './api/v1';
const LABELS = {
  status: { new: 'Ny', dialog: 'Dialog', on_hold: 'Avventer', handover: 'Oppstartsoverlevering', closed: 'Avsluttet' },
  bpa: { unclear: 'Uavklart', application: 'Søknad', awaiting_decision: 'Venter på vedtak', decision_made: 'Vedtak foreligger', provider_change: 'Leverandørbytte' },
  source: { website: 'Nettside', email: 'E-post', phone: 'Telefon', fair: 'Messe', referral: 'Anbefaling' },
  activityType: { call: 'Telefon', meeting: 'Møte', email: 'E-post', sms: 'SMS', note: 'Notat' },
  activityOutcome: { reached: 'Fikk kontakt', no_answer: 'Ikke svar', message_left: 'La igjen beskjed', meeting_booked: 'Møte avtalt' },
  closeOutcome: { won: 'Vunnet – oppstart', lost_other_provider: 'Tapt – valgte annen leverandør', lost_not_relevant: 'Tapt – ikke aktuelt lenger', lost_no_response: 'Tapt – ingen respons', invalid: 'Feilregistrert eller dublett', other: 'Annet' },
  handoff: { pending: 'Venter på bekreftelse', confirmed: 'Bekreftet', cancelled: 'Trukket', declined: 'Avslått' },
};
const FIELD_LABELS = { name: 'Saksnavn', municipality: 'Kommune', department: 'Avdeling', team: 'Team', ownerId: 'Ansvarlig', status: 'Kontaktløp', bpa: 'BPA-prosess', source: 'Kilde', reason: 'Årsak', closeOutcome: 'Utfall ved avslutning', type: 'Aktivitetstype', outcome: 'Utfall', note: 'Notat', agreementDate: 'Avtale inngått', startDate: 'Faktisk oppstart', 'action.dueDate': 'Frist', 'action.assigneeId': 'Ansvarlig for handling', 'contact.email': 'E-post', 'contact.displayName': 'Kontaktperson', toUserId: 'Mottaker', next: 'Neste steg', purpose: 'Formål' };
const EVENT_TEXT = { 'case.create': 'Henvendelse registrert', 'case.update': 'Sak oppdatert', 'action.complete': 'Oppfølging fullført, nytt steg avtalt', 'handoff.request': 'Overlevering forespurt', 'handoff.confirm': 'Overlevering bekreftet', 'case.reassign': 'Eierskifte gjennomført', 'activity.create': 'Aktivitet logget' };
const code = (kind, label) => Object.entries(LABELS[kind]).find(([, text]) => text === label)?.[0] ?? label;
const osloDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Oslo' });

class ApiProblem extends Error {
  constructor(status, problem) { super(describe(status, problem)); this.status = status; this.code = problem?.code; this.mayConfirm = problem?.mayConfirm === true; }
}
function describe(status, p) {
  if (!p) return 'Serveren svarte ikke som forventet (' + status + ').';
  if (p.code === 'validation_failed') return (p.errors || []).map(e => (FIELD_LABELS[e.field] ? FIELD_LABELS[e.field] + ': ' : '') + e.message).join(' ');
  if (p.code === 'possible_duplicate') {
    const names = (p.matches || []).map(m => m.name).join(', ');
    return 'Mulig dublett' + (names ? ': ' + names + '.' : '.') + (p.outsideScope ? ' Det finnes et mulig treff utenfor ditt omfang.' : '') + (p.mayConfirm ? ' Kontroller eksisterende sak. Du kan bekrefte nedenfor at dette ikke er en dublett.' : ' Kontroller eksisterende sak, eller be teamleder vurdere saken.');
  }
  if (p.code === 'precondition_failed') return 'Saken er endret av andre siden du åpnet den. Ingenting er lagret. Lukk dialogen og åpne saken på nytt for å se gjeldende versjon.';
  if (p.code === 'unauthenticated') return 'Sesjonen er utløpt. Last siden på nytt.';
  return p.title || 'Forespørselen ble avvist.';
}

async function call(method, path, { body, ifMatch, base = API, headers = {}, raw = false } = {}) {
  const response = await fetch(base + path, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(ifMatch ? { 'If-Match': ifMatch } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null; try { json = await response.json(); } catch { /* tomt svar */ }
  if (!response.ok) throw new ApiProblem(response.status, json);
  return raw ? { status: response.status, body: json, headers: response.headers } : json;
}

// Fra API-ets normaliserte sak til det flate sakskortet arbeidsflaten viser.
function flatten(c) {
  const contact = c.contacts.find(k => k.primary) || c.contacts[0] || null;
  const h = c.lastHandoff;
  return {
    id: c.id, name: c.name, municipality: c.municipality, department: c.department, team: c.team,
    owner: c.ownerId || '', assignee: c.openAction?.assigneeId || '',
    status: LABELS.status[c.status] || c.status, bpa: LABELS.bpa[c.bpa] || c.bpa, source: LABELS.source[c.source] || c.source,
    contact: contact?.displayName || '', email: contact?.email || '', phone: contact?.phone || '',
    nextAction: c.openAction?.description || '', due: c.openAction?.dueDate || '',
    reason: c.reason || '', closeOutcome: LABELS.closeOutcome[c.closeOutcome] || '',
    activities: (c.activities || []).map(a => ({ id: a.id, type: LABELS.activityType[a.type] || a.type, outcome: LABELS.activityOutcome[a.outcome] || '', note: a.note || '', by: a.by, at: a.at })),
    agreementDate: c.agreementDate || '', startDate: c.startDate || '',
    createdAt: osloDate.format(new Date(c.createdAt)),
    handoff: h ? { from: h.fromUserId, to: h.toUserId, state: LABELS.handoff[h.state] || h.state } : null,
    completedActions: c.completedActions,
    _etag: '"' + c.revision + '"', _actionId: c.openAction?.id || null, _handoffId: c.pendingHandoff?.id || null,
  };
}

export function createApiSource() {
  let me = null, byId = new Map(), names = new Map();
  const find = id => byId.get(id);
  const source = {
    mode: 'api',
    warning: '',
    async init() {
      let actors = [];
      try { actors = (await call('GET', '/dev/users', { base: '.' })).users.map(u => ({ id: u.id, name: u.displayName })); } catch { /* ingen utviklingsinnlogging */ }
      try { me = await call('GET', '/me'); }
      catch (error) {
        if (error.status !== 401 || !actors.length) throw new Error('Innlogging er ikke konfigurert for dette miljøet.');
        // Bare med utviklingsadapteren: velg første testbruker. Dette er ikke innlogging.
        await call('POST', '/dev/login', { base: '.', body: { userId: actors[0].id } });
        me = await call('GET', '/me');
      }
      const can = op => me.operations.includes(op);
      let users = [];
      if (can('directory.read')) users = (await call('GET', '/users')).items.map(u => ({ id: u.id, name: u.displayName }));
      names = new Map([...actors, ...users].map(u => [u.id, u.name]));
      return {
        actor: me.user.id, users, actors: actors.length ? actors : [{ id: me.user.id, name: me.user.displayName }],
        org: { departments: me.codebook.departments, defaults: { department: me.user.departments[0] || '', team: me.user.teams[0] || '' } },
        caps: { cases: can('case.search'), create: can('case.create'), aggregate: can('report.aggregate'), reassign: can('case.reassign'), export: can('case.export'), audit: can('audit.read'), admin: can('admin.config'), intake: can('intake.submit'), activity: can('activity.create'), reset: me.profile === 'development' && me.identityKind === 'dev' },
        profile: { name: me.user.displayName, roles: me.user.roles, departments: me.user.departments, teams: me.user.teams, access: me.access },
        texts: {
          saved: 'Saken er lagret på serveren.',
          handoffSent: 'Overlevering sendt. Ansvar flyttes når mottaker bekrefter.',
          reportScope: 'Saker i ditt omfang.',
          actorNote: 'Bytt testbruker øverst for å prøve mottak av overlevering. Tilgang avgjøres av serveren for hver testbruker.',
          banner: me.identityKind === 'dev'
            ? 'Utviklingsmodus med fiktive data på server. Testinnlogging uten passord og lagring i minnet. Ikke registrer reelle personopplysninger.'
            : 'Testmiljø. Ikke registrer reelle personopplysninger før løsningen er godkjent.',
          footer: 'Fiktive data lagres i serverens minne og forsvinner ved omstart.',
          actorLabel: me.identityKind === 'dev' ? 'Testbruker (uten passord)' : 'Innlogget',
        },
      };
    },
    async setActor(id) { await call('POST', '/dev/login', { base: '.', body: { userId: id } }); },
    async list() {
      const all = []; let cursor = null;
      do {
        const page = await call('GET', '/cases?limit=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        all.push(...page.items); cursor = page.nextCursor;
      } while (cursor);
      const flat = all.map(flatten);
      byId = new Map(flat.map(c => [c.id, c]));
      return flat;
    },
    async history(id) {
      const { items } = await call('GET', `/cases/${id}/events`);
      return items.map(e => ({ at: e.at, text: (EVENT_TEXT[e.operation] || e.operation) + (names.get(e.actorId) ? ' · ' + names.get(e.actorId) : '') + (e.operation === 'case.update' && e.changedFields.length ? ' · felt: ' + e.changedFields.join(', ') : '') }));
    },
    async save(d) {
      const existing = d.id ? find(d.id) : null;
      const body = {
        name: d.name, municipality: d.municipality, department: d.department, team: d.team,
        status: code('status', d.status), bpa: code('bpa', d.bpa), source: code('source', d.source),
        reason: d.reason || '', agreementDate: d.agreementDate || '', startDate: d.startDate || '',
      };
      if (existing || d.closeOutcome) body.closeOutcome = d.closeOutcome ? code('closeOutcome', d.closeOutcome) : '';
      if (d.contact || d.email || d.phone || existing?.contact) body.contact = { displayName: d.contact || 'Ikke oppgitt', email: d.email || '', phone: d.phone || '' };
      if (body.status !== 'closed') body.action = { description: d.nextAction || '', dueDate: d.due || '' };
      if (d.confirmNotDuplicate) body.confirmNotDuplicate = true;
      // If-Match er revisjonen dialogen ble åpnet med. En nyere revisjon fra listen brukes aldri,
      // ellers ville et nytt forsøk etter 412 overskrive andres endringer med utdaterte felt.
      if (existing) await call('PATCH', '/cases/' + d.id, { body, ifMatch: d.etag || existing._etag });
      else await call('POST', '/cases', { body: { ...body, ownerId: d.owner } });
    },
    async completeFollowup(id, { nextAction, due, etag }) {
      const c = find(id);
      await call('POST', `/cases/${id}/actions/${c._actionId}/complete`, { body: { next: { description: nextAction, dueDate: due } }, ifMatch: etag || c._etag });
    },
    async logActivity(id, { type, outcome, note, etag }) {
      const body = { type: code('activityType', type), note: note || '' };
      if (outcome) body.outcome = code('activityOutcome', outcome);
      await call('POST', `/cases/${id}/activities`, { body, ifMatch: etag || find(id)._etag });
    },
    async requestHandoff(id, recipient, etag) { await call('POST', `/cases/${id}/handoffs`, { body: { toUserId: recipient }, ifMatch: etag || find(id)._etag }); },
    async acceptHandoff(id, etag) { const c = find(id); await call('POST', `/cases/${id}/handoffs/${c._handoffId}/confirm`, { body: {}, ifMatch: etag || c._etag }); },
    async reassign(id, { toUserId, reason, etag }) { await call('POST', `/cases/${id}/reassign`, { body: { toUserId, reason }, ifMatch: etag || find(id)._etag }); },
    async exportCases(purpose) { return call('POST', '/exports', { body: { purpose } }); },
    async auditEvents({ outcome } = {}) {
      const filter = outcome ? '&outcome=' + encodeURIComponent(outcome) : '';
      const { total } = await call('GET', '/audit-events?limit=1' + filter);
      const page = await call('GET', `/audit-events?limit=200&cursor=${Math.max(0, total - 200)}` + filter);
      return { total, items: page.items.reverse().map(e => ({ ...e, actorName: names.get(e.actorId) || (e.actorId ? 'Annen bruker' : 'Uten sesjon') })) };
    },
    async adminConfig() { return call('GET', '/admin/config'); },
    async submitIntake(payload, key) {
      const result = await call('POST', '/intake/web-form', { body: payload, headers: { 'Idempotency-Key': key }, raw: true });
      return { status: result.status, submissionId: result.body.submissionId, replayed: result.headers.get('idempotent-replayed') === 'true' };
    },
    async resetDemo() { await call('POST', '/dev/reset', { base: '.', body: {} }); },
    async aggregate({ groupBy, from, to }) {
      const params = new URLSearchParams({ groupBy }); if (from) params.set('from', from); if (to) params.set('to', to);
      const result = await call('GET', '/reports/aggregate?' + params);
      const label = key => LABELS[groupBy]?.[key] || me.codebook.departments.flatMap(d => [d, ...d.teams]).find(x => x.code === key)?.label || key;
      return { ...result, groups: result.groups.map(g => ({ ...g, label: label(g.key) })) };
    },
  };
  return source;
}
