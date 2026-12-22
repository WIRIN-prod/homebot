'use client';

// The elements the model fills with data through Homebot's UI tools: one component per tool, drawn in the chat.
import { Component, createContext } from 'react';
import ImageViewer from './image-viewer';
import Diagram from './diagram';
import DataTable from './data-table';
import Chart from './chart';
import InfoCard from './info-card';
import { AppBuild, AppReady } from './app';
import ChoiceAsk from './choice-ask';
import ConfirmAsk from './confirm-ask';
import FormAsk from './form-ask';

export const ELEMENTS = { show_image: ImageViewer, show_diagram: Diagram, show_table: DataTable, show_chart: Chart, show_card: InfoCard, ask_choice: ChoiceAsk, ask_confirm: ConfirmAsk, ask_form: FormAsk, app_build: AppBuild, app_ready: AppReady };

// what the chat lends its elements: where a picture loads from ({ url } | { link } | {}), opening a file, and its Markdown
export const ElementContext = createContext({ image: () => ({}), open: () => null, markdown: (text) => text });

function Fallback({ ui }) {
  return <div className="ui-error rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
    <p>This element couldn’t be shown</p>
    <details><summary className="cursor-pointer text-xs">Data</summary>
      <pre className="max-h-60 overflow-auto font-mono text-xs whitespace-pre-wrap wrap-anywhere">{JSON.stringify(ui, null, 2)}</pre></details>
  </div>;
}

class Guard extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <Fallback ui={this.props.ui}/> : this.props.children; }
}

// bad data throws inside the element and lands here, never in the chat
export function Element({ ui, answer, onAnswer }) {
  const Shown = ELEMENTS[ui?.tool];
  if (!Shown || !ui.data || typeof ui.data !== 'object') return <Fallback ui={ui}/>;
  return <Guard ui={ui}><Shown data={ui.data} answer={answer} onAnswer={onAnswer}/></Guard>;
}

// elements check their own data: a wrong shape throws, and Guard shows the fallback
export function need(ok) { if (!ok) throw new Error('This element’s data has the wrong shape.'); }
export const list = (v) => (Array.isArray(v) ? v : []);

// the line under an ask element. answer: null while it is open, { text } when your next message came from it, { none: true } when it did not
export function AskStatus({ answer }) {
  const said = !answer ? 'Waiting for your answer' : typeof answer.text === 'string' ? `Answered: ${answer.text}` : 'Not answered';
  return <p className="ui-ask-status text-xs whitespace-pre-wrap wrap-anywhere text-muted-foreground" role="status">{said}</p>;
}
