'use client';

// ask_confirm: a yes or no with a short explanation and the model's own button labels
import { Button } from '@/components/ui/button';
import { AskStatus, need } from './index';

export default function ConfirmAsk({ data, answer, onAnswer }) {
  need(typeof data.question === 'string');
  const yes = typeof data.yes === 'string' && data.yes ? data.yes : 'Yes', no = typeof data.no === 'string' && data.no ? data.no : 'No';
  // the answer is the label you tapped, sent as your next message
  return <div className="ui-confirm flex flex-col gap-2">
    <p className="text-sm font-medium whitespace-pre-wrap wrap-anywhere">{data.question}</p>
    {typeof data.detail === 'string' && <p className="text-sm whitespace-pre-wrap wrap-anywhere text-muted-foreground">{data.detail}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!onAnswer} onClick={() => onAnswer?.(yes)}>{yes}</Button>
      <Button size="sm" variant="outline" disabled={!onAnswer} onClick={() => onAnswer?.(no)}>{no}</Button>
    </div>
    <AskStatus answer={answer}/>
  </div>;
}
