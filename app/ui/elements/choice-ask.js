'use client';

// ask_choice: a question with 2–8 options. One pick answers with a tap; several picks, or your own words, go with Send, as your next message.
// Claude's own questions draw with the same Choices.
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FieldLegend, FieldSet } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { AskStatus, list, need } from './index';

// options: [{ label, description? }]. Side by side where there is room, stacked below 480px (and always when they carry descriptions)
export function Choices({ question, options, multiple, value, onValueChange, disabled, children }) {
  const stack = options.some((o) => o.description);
  return <FieldSet className="ui-choice gap-2">
    <FieldLegend variant="label" className="mb-0 whitespace-pre-wrap wrap-anywhere">{question}</FieldLegend>
    <ToggleGroup variant="outline" multiple={multiple} value={value} onValueChange={onValueChange} disabled={disabled}
      className={stack ? 'w-full flex-col items-stretch' : 'w-full flex-col items-stretch min-[480px]:w-fit min-[480px]:flex-row min-[480px]:flex-wrap min-[480px]:items-center'}>
      {options.map((o) => <ToggleGroupItem key={o.label} value={o.label} className="h-auto min-h-8 flex-col items-start justify-center gap-0 py-1.5 text-left whitespace-normal wrap-anywhere aria-pressed:border-primary aria-pressed:disabled:opacity-100">
        <span>{o.label}</span>{o.description && <span className="text-xs font-normal text-muted-foreground">{o.description}</span>}
      </ToggleGroupItem>)}
    </ToggleGroup>
    {children}
  </FieldSet>;
}

// onAnswer(text) sends the answer as your next message and says whether that went through; it is null once the element is closed
export default function ChoiceAsk({ data, answer, onAnswer }) {
  need(typeof data.question === 'string');
  const options = [...new Set(list(data.options).filter((o) => typeof o === 'string'))];
  need(options.length > 0);
  const multiple = data.multiple === true;
  const [picked, setPicked] = useState([]);
  const [other, setOther] = useState('');
  const own = other.trim().slice(0, 4000);
  // only offered options get through, plus your own words where "Other" is offered
  const send = (choice) => Promise.resolve(onAnswer?.(choice.join(', '))).then((ok) => { if (ok === false) setPicked([]); }); // failed: tap again
  const pick = (value) => {
    const valid = value.filter((v) => options.includes(v));
    setPicked(valid);
    if (!multiple && valid.length === 1) send(valid); // one tap answers
  };
  const ready = multiple ? picked.length + (own ? 1 : 0) > 0 : !!own;
  return <Choices question={data.question} options={options.map((label) => ({ label }))} multiple={multiple} value={answer ? [] : picked} onValueChange={pick} disabled={!onAnswer}>
    {onAnswer && (data.other === true || multiple) && <div className="flex gap-2">
      {data.other === true && <Input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Something else…" aria-label={`Your own answer: ${data.question}`} maxLength={4000} className="min-w-0 flex-1"/>}
      {ready && <Button size="sm" className="shrink-0" onClick={() => send(multiple ? [...picked, ...(own && data.other === true ? [own] : [])] : [own])}>Send</Button>}
    </div>}
    <AskStatus answer={answer}/>
  </Choices>;
}
