'use client';

// show_table: columns and rows; rows of any length (the service does not match them to the columns), sideways scroll inside
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { need } from './index';

const cell = (v) => (typeof v === 'string' || typeof v === 'number' ? v : '');

export default function DataTable({ data }) {
  need(Array.isArray(data.columns) && Array.isArray(data.rows) && data.rows.every(Array.isArray));
  const width = Math.max(data.columns.length, ...data.rows.map((r) => r.length));
  const at = Array.from({ length: width }, (_, i) => i);
  return <div className="ui-table min-w-0 rounded-md border">
    <Table>
      {data.caption && <TableCaption className="my-2 px-2">{String(data.caption)}</TableCaption>}
      <TableHeader><TableRow>{at.map((i) => <TableHead key={i}>{cell(data.columns[i])}</TableHead>)}</TableRow></TableHeader>
      <TableBody>{data.rows.map((r, n) => <TableRow key={n}>{at.map((i) => <TableCell key={i} className={typeof r[i] === 'number' ? 'text-right tabular-nums' : undefined}>{cell(r[i])}</TableCell>)}</TableRow>)}</TableBody>
    </Table>
  </div>;
}
