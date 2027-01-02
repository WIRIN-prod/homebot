'use client';

// The model menu for an agent with hundreds of models (OpenCode): grouped by provider, with a search box.
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Command, CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { modelGroups } from '../../lib/chat';

export default function ModelPicker({ models, model, effort, label, onPick, onEffort, name = 'Model and effort' }) {
  const [open, setOpen] = useState(false);
  const efforts = (models.find((m) => m.value === (model || '')) || models[0])?.efforts || [];
  return <>
    <Button variant="ghost" size="sm" className="model-menu min-w-0 shrink rounded-full border bg-muted/50 max-md:h-11" onClick={() => setOpen(true)} aria-label={name} title={name === 'Model and effort' ? 'Applies from your next message' : name}>
      <span className="truncate">{label}{effort && ` · ${effort}`}</span><ChevronDown data-icon="inline-end"/>
    </Button>
    <CommandDialog open={open} onOpenChange={setOpen} title="Model" description="Search the models of your providers" className="model-picker">
      <Command label="Search models"><div className="flex items-center justify-between px-4 pt-3 font-semibold">Model and effort<Button variant="ghost" size="sm" onClick={() => setOpen(false)}>Done</Button></div>
        <CommandInput placeholder="Search models…"/>
        <CommandList className="max-h-[50dvh]">
          <CommandEmpty>No model matches.</CommandEmpty>
          {modelGroups(models).map(([group, list]) => <CommandGroup key={group} heading={group || undefined}>
            {list.map((m) => <CommandItem key={m.value} value={m.value || 'default'} keywords={[m.label, group]} data-checked={m.value === (model || '')} onSelect={() => { onPick(m.value); if (!m.efforts?.length) setOpen(false); }}>
              <span className="truncate">{m.label}</span>
            </CommandItem>)}
          </CommandGroup>)}
        </CommandList>
        {efforts.length > 0 && <div className="flex flex-wrap items-center gap-2 border-t p-2 text-xs text-muted-foreground">
          <span>Effort</span>
          <ToggleGroup variant="outline" size="sm" value={[effort || 'default']} onValueChange={([next]) => next && onEffort(next === 'default' ? '' : next)} aria-label="Effort">
            {['default', ...efforts].map((e) => <ToggleGroupItem key={e} value={e}>{e}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>}
      </Command>
    </CommandDialog>
  </>;
}
