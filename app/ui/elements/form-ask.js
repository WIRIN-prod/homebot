'use client';

// ask_form: up to 6 fields (text, number, select, toggle) with labels, defaults and required flags
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { longDefault, oneLine } from '../../../lib/chat';
import { AskStatus, list, need } from './index';

const TYPES = ['text', 'number', 'select', 'toggle'];
// only known, typed parts of each field
function fieldsOf(data) {
  return list(data.fields).filter((f) => f && typeof f.name === 'string' && TYPES.includes(f.type)).map((f) => {
    // what is sent is what shows: a label or an option is one line
    const options = f.type === 'select' ? list(f.options).filter((o) => typeof o === 'string' && o === oneLine(o)) : [];
    const d = f.default;
    const start = f.type === 'toggle' ? d === true : f.type === 'number' ? (typeof d === 'number' ? String(d) : '')
      : f.type === 'select' ? (options.includes(d) ? d : '') : (typeof d === 'string' ? d : '');
    return { name: f.name, label: oneLine(typeof f.label === 'string' && f.label ? f.label : f.name), type: f.type, options, required: f.required === true, start };
  });
}
// onAnswer(text) sends one "Label: value" line per filled field as your next message; null once the element is closed
export default function FormAsk({ data, answer, onAnswer }) {
  const fields = fieldsOf(data);
  need(fields.length > 0);
  const id = useId();
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.name, f.start])));
  const value = (f) => (answer ? f.start : values[f.name]); // closed, it looks the same before and after a reload
  const set = (name, v) => setValues((old) => ({ ...old, [name]: v }));
  // what is sent, held to the fields: empty ones are left out, a required one, a bad number or an unknown option keeps Send off
  const lines = [];
  let ready = true;
  for (const f of fields) {
    const v = values[f.name];
    if (f.type === 'toggle') { lines.push(`${f.label}: ${v ? 'Yes' : 'No'}`); continue; }
    if (v === '' || !v.trim()) { if (f.required) ready = false; continue; }
    if ((f.type === 'number' && !Number.isFinite(Number(v))) || (f.type === 'select' && !f.options.includes(v)) || v.length > 4000) { ready = false; continue; }
    lines.push(`${f.label}: ${f.type === 'number' ? Number(v) : v}`);
  }
  const off = !onAnswer;
  return <form className="ui-form flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (ready && onAnswer) onAnswer(lines.join('\n')); }}>
    {typeof data.title === 'string' && <p className="text-sm font-medium wrap-anywhere">{data.title}</p>}
    <FieldGroup className="gap-3">
      {fields.map((f, i) => {
        const key = `${id}-${i}`;
        const label = <FieldLabel htmlFor={key}>{f.label}{f.required && <span className="text-muted-foreground" aria-hidden> *</span>}</FieldLabel>;
        if (f.type === 'toggle') return <Field key={key} orientation="horizontal" className="justify-between">{label}<Switch id={key} checked={value(f)} disabled={off} onCheckedChange={(on) => set(f.name, on)} aria-label={f.label}/></Field>;
        if (f.type === 'select') {
          const items = f.options.map((o) => ({ value: o, label: o }));
          return <Field key={key}>{label}<Select value={value(f) || null} onValueChange={(v) => set(f.name, v ?? '')} items={items} disabled={off}>
            <SelectTrigger id={key} className="w-full"><SelectValue placeholder="Choose…"/></SelectTrigger>
            <SelectContent><SelectGroup>{items.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectGroup></SelectContent>
          </Select></Field>;
        }
        // an input shows one line of one width: a longer default gets a box that grows to show all of it
        if (f.type === 'text' && longDefault(f.start)) return <Field key={key}>{label}<Textarea id={key} maxLength={4000} required={f.required} rows={Math.min(200, value(f).split('\n').reduce((n, l) => n + Math.ceil((l.length || 1) / 30), 0))}
          value={value(f)} disabled={off} onChange={(e) => set(f.name, e.target.value)}/></Field>;
        return <Field key={key}>{label}<Input id={key} type={f.type === 'number' ? 'number' : 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined} maxLength={4000} required={f.required}
          value={value(f)} disabled={off} onChange={(e) => set(f.name, e.target.value)}/></Field>;
      })}
    </FieldGroup>
    {onAnswer && <Button type="submit" size="sm" className="self-start" disabled={!ready}>Send</Button>}
    <AskStatus answer={answer}/>
  </form>;
}
