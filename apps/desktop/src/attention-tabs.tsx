import type { KeyboardEvent } from 'react';

export const attentionTabs = [
  { id: 'pedidos', title: 'Pedidos' },
  { id: 'conversaciones', title: 'Conversaciones' },
  { id: 'plataformas', title: 'Plataformas' },
  { id: 'revisiones', title: 'Revisiones' },
  { id: 'historial', title: 'Historial' },
] as const;
export type AttentionTab = typeof attentionTabs[number]['id'];

export function AttentionTabs({ selected, onSelect, counts }: {
  selected: AttentionTab; onSelect: (tab: AttentionTab) => void;
  counts: Partial<Record<AttentionTab, number>>;
}) {
  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'ArrowRight' ? (index + 1) % attentionTabs.length
      : event.key === 'ArrowLeft' ? (index + attentionTabs.length - 1) % attentionTabs.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? attentionTabs.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    const buttons = event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    onSelect(attentionTabs[next]!.id);
    buttons[next]?.focus();
  }
  return <div className="attention-tabs" role="tablist" aria-label="Secciones de Atención">
    {attentionTabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={`attention-tab-${tab.id}`}
      aria-controls={`attention-panel-${tab.id}`} aria-selected={selected === tab.id} tabIndex={selected === tab.id ? 0 : -1}
      onClick={() => onSelect(tab.id)} onKeyDown={event => navigate(event, index)}>
      {tab.title}{counts[tab.id] !== undefined && <span className="count" aria-label={`${counts[tab.id]} registros`}>{counts[tab.id]}</span>}
    </button>)}
  </div>;
}
