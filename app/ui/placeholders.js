// What stands where a page will be until its code and data are here: its shape, under a header as tall as the real one,
// so nothing jumps when the page arrives. A header here copies its page's own classes: change the two together.
import { Plus, Rocket, Workflow } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';

const Loading = ({ className = '', children }) => <div className={`placeholder flex size-full min-h-0 flex-1 flex-col ${className}`} role="status" aria-label="Loading">{children}</div>;
const Header = ({ className = 'gap-2 px-3.5 py-2', children }) => <header className={`flex flex-wrap items-center border-b ${className}`}>{children}</header>;
const Title = () => <Skeleton className="h-7 w-24 [.phone_&]:h-11"/>; // as tall as a phone's Back button, which shares its row
const Action = ({ className = '' }) => <Skeleton className={`h-7 w-20 [.phone_&]:min-h-11 ${className}`}/>;

// as wide as the button it stands for, so a narrow header wraps where the real one does
const Named = ({ icon: Icon, className = '', children }) => <Skeleton className={`flex h-7 items-center px-2.5 text-xs font-medium ${className}`}><span className="invisible flex items-center gap-1"><Icon className="size-3.5"/>{children}</span></Skeleton>;

export const Columns = () => <div className="flex gap-3 overflow-hidden">{[0, 1, 2].map((i) => <div key={i} className="flex w-72 shrink-0 flex-col gap-2 rounded-xl bg-muted/40 p-2"><Skeleton className="h-6 w-24"/><Skeleton className="h-20"/><Skeleton className="h-20"/></div>)}</div>;
export const AppCards = () => <div className="grid gap-3 @lg:grid-cols-2"><Skeleton className="h-36"/><Skeleton className="h-36"/></div>;
export const Charts = () => <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-56"/><Skeleton className="h-56"/></div>;
const RowList = () => <div className="flex flex-col gap-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-(--row) shrink-0"/>)}</div>;
export const Rows = () => <Loading><RowList/></Loading>;

export const BoardPage = () => <Loading>
  <Header className="min-h-13 gap-2 px-4 py-1.5 max-md:gap-1 max-md:px-2.5 max-md:py-1"><Skeleton className="h-6 w-16"/><span className="flex-1"/>
    {/* a desktop has these three in the list beside the board */}
    <div className="order-1 flex basis-full gap-2 md:hidden"><Named icon={Workflow} className="h-11">Workflows</Named><Named icon={Rocket} className="h-11">Pipelines</Named><Skeleton className="h-11 w-11"/></div><Named icon={Plus} className="max-md:h-11">New ticket</Named>
    <Skeleton className="h-8 w-36 max-md:order-last max-md:h-11 max-md:basis-full"/></Header>
  <div className="min-h-0 flex-1 overflow-hidden p-3"><Columns/></div>
</Loading>;

export const AppsPage = () => <Loading>
  <Header className="min-h-13 gap-2 px-4 py-2"><span className="flex-1"/><Action/><Action/></Header>
  <div className="@container min-h-0 flex-1 overflow-hidden p-3.5"><AppCards/></div>
</Loading>;

export const DashboardPage = () => <Loading>
  <Header><Title/><span className="flex-1"/><Action className="max-sm:order-last max-sm:w-full"/></Header>
  <div className="min-h-0 flex-1 overflow-hidden p-3.5"><Charts/></div>
</Loading>;

// Runs, Flows and one run
export const ListPage = () => <Loading>
  <Header><Title/><span className="flex-1"/><Action/></Header>
  <div className="min-h-0 flex-1 overflow-hidden p-3.5"><RowList/></div>
</Loading>;

export const AppPage = ({ nav }) => <Loading>
  <Header className="min-h-13 gap-2 px-4 py-2">{nav}<div className="min-w-40 flex-1"><Skeleton className="h-6 w-40"/><Skeleton className="h-4 w-56"/></div><Action/><Action/></Header>
  <div className="min-h-0 flex-1 overflow-hidden p-3.5"><Charts/></div>
</Loading>;

export const MemoryPage = () => <Loading>
  <Header className="gap-2 px-4 py-2.5"><Skeleton className="h-6 w-48"/><span className="flex-1"/><Action/></Header>
  <div className="p-4"><RowList/></div>
</Loading>;

export const ChatPage = ({ phone }) => <Loading className="chat-pane">
  {!phone && <Header className="min-h-13 gap-2 py-1.5 pr-2 pl-3"><Title/></Header>}
  <div className="flex flex-col items-end gap-3 p-4"><Skeleton className="h-10 w-2/3"/><Skeleton className="h-24 w-full"/></div>
</Loading>;

export const TerminalPage = () => <Loading className="bg-(--term-pane)">
  <header className="flex h-13 shrink-0 items-center gap-2 border-b bg-card px-4"><Title/></header>
</Loading>;
