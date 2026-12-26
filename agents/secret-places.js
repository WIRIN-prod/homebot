// What the Secrets screen shows: where this person may put one, who can use what is kept there, and the list with
// those words. The same rules as `allowed` in secrets.js with `manage`, which stays the check; no value is here.
export function secretPlaces(me, who, { teams, projects, apps }) {
  if (!me.can('secrets')) return [];
  return [
    { kind: 'person', owner: who.user, label: 'You', who: 'Only you: your own chats and workspace.' },
    ...(me.can('providers') ? [{ kind: 'org', owner: who.org, label: 'Organisation', who: 'Everyone’s chats and agents. Administrators set it.' }] : []),
    ...(me.can('secrets.team') ? teams.filter((t) => !t.archived && me.leads(t.id))
      .map((t) => ({ kind: 'team', owner: t.id, label: `Team ${t.name}`, who: `Members of ${t.name}, not its viewers.` })) : []),
    ...projects.filter((p) => me.runsWork(p.id)).map((p) => ({ kind: 'project', owner: p.id, label: `Project ${p.label}`,
      who: p.team ? 'Its board runs and pipelines, and team administrators in its workspace.' : 'Your runs and pipelines in this project.' })),
    ...apps.filter((a) => me.useApp(a.id)).map((a) => ({ kind: 'app', owner: a.id, label: `App ${a.name}`, who: 'The app itself. Whoever may change the app can make it show the value.' })),
  ];
}

export function secretsView(rows, places) {
  const at = new Map(places.map((p) => [`${p.kind} ${p.owner}`, p]));
  return { places, secrets: rows.map((s) => { const p = at.get(`${s.kind} ${s.owner}`); return { ...s, label: p?.label || s.owner, who: p?.who || '' }; }) };
}
