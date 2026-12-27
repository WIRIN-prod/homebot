'use client';

// One broken screen or list says so where it stood; the rest keeps working. React logs what was thrown to the console,
// and none of it is shown to the person.
import { Component, createContext, useContext } from 'react';
import { Button } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { BackButton } from './phone/phone-shell';

// at: the address, so going elsewhere clears an error. home: go to Home. retry: reads again what Shell holds.
export const Where = createContext({ at: '' });

export const Broken = ({ children }) => <Empty role="alert" className="broken size-full">
  <EmptyHeader><EmptyTitle>Something went wrong</EmptyTitle><EmptyDescription>This part of Homebot could not be shown.</EmptyDescription></EmptyHeader>
  <EmptyContent className="flex-row flex-wrap justify-center">{children}</EmptyContent>
</Empty>;

class Catch extends Component {
  state = { failed: false, at: this.props.at };
  static getDerivedStateFromError() { return { failed: true }; }
  static getDerivedStateFromProps({ at }, state) { return at === state.at ? null : { at, failed: false }; }
  again = async () => { await this.props.retry?.(); this.setState({ failed: false }); };
  render() {
    const { nav, back, home, children } = this.props;
    if (!this.state.failed) return children;
    return <div className="flex size-full min-h-0 flex-1 flex-col">
      {(back || nav) && <header className="flex h-(--tabs) shrink-0 items-center border-b px-1 [&>button]:size-11">{back ? <BackButton onBack={back}/> : nav}</header>}
      <Broken><Button onClick={this.again}>Try again</Button><Button variant="outline" onClick={home}>Go to Home</Button></Broken>
    </div>;
  }
}

// nav: the workbench's navigation button; back: the phone's pushed screen
export default function Boundary(props) {
  return <Catch {...useContext(Where)} {...props}/>;
}
