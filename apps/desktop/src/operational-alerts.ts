import { useEffect, useRef, useState } from 'react';
import type { Role, Snapshot } from './types';

type Alert = 'order' | 'human';
const messages = { order: 'Nuevo pedido.', human: 'Se requiere atención humana.' };
const tones = {
  order: [[660, 0.13, 0], [880, 0.13, 0.12], [1175, 0.23, 0.24]],
  human: [[370, 0.19, 0], [294, 0.24, 0.2], [370, 0.22, 0.48]],
} as const;
const muteKey = 'copiloto.operational-alerts.muted';

function alertsIn(snapshot: Snapshot, role: Role): { id: string; kind: Alert }[] {
  const orders = snapshot.orders.filter(order => role === 'cocina'
    ? order.status === 'confirmado' && order.paymentConfirmation
    : order.status === 'borrador' || order.status === 'pendiente_revision');
  const alerts = orders.map(order => ({ id: 'order:' + order.id, kind: 'order' as const }));
  const human = role === 'cocina' ? [] : snapshot.channelEvents
    .filter(event => event.status === 'human_required' || event.status === 'failed')
    .map(event => ({ id: 'human:' + event.id, kind: 'human' as const }));
  return [...human, ...alerts];
}

function playCue(context: AudioContext, kind: Alert) {
  const start = context.currentTime + 0.015;
  for (const [frequency, duration, offset] of tones[kind]) {
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    const at = start + offset;
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, at);
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.15, at + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.002, at + duration);
    oscillator.connect(volume).connect(context.destination);
    oscillator.onended = () => { oscillator.disconnect(); volume.disconnect(); };
    oscillator.start(at);
    oscillator.stop(at + duration);
  }
}

function speakCue(kind: Alert) {
  const engine = window.speechSynthesis;
  const voice = engine?.getVoices().find(item => item.localService && /^es(?:[-_]|$)/i.test(item.lang));
  if (!voice) return;
  const utterance = new SpeechSynthesisUtterance(messages[kind]);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  utterance.rate = 1.06;
  utterance.pitch = 0.84;
  utterance.volume = 0.8;
  engine.speak(utterance);
}

export function useOperationalAlerts(snapshot: Snapshot, ready: boolean, role: Role) {
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem(muteKey) === 'true'; } catch { return false; }
  });
  const seen = useRef<Set<string> | null>(null);
  const audio = useRef<AudioContext | null>(null);
  const timers = useRef(new Set<number>());
  const stop = () => {
    for (const timer of timers.current) window.clearTimeout(timer);
    timers.current.clear();
    const context = audio.current;
    audio.current = null;
    if (context) void context.close().catch(() => {});
    window.speechSynthesis?.cancel();
  };
  useEffect(() => stop, []);
  useEffect(() => {
    if (muted || !ready) stop();
  }, [muted, ready]);
  useEffect(() => {
    if (!ready) return;
    const current = alertsIn(snapshot, role);
    const previous = seen.current;
    if (!previous) {
      seen.current = new Set(current.map(alert => alert.id));
      return;
    }
    const fresh = new Set(current.filter(alert => !previous.has(alert.id)).map(alert => alert.kind));
    for (const alert of current) previous.add(alert.id);
    if (muted) return;
    [...fresh].forEach((kind, index) => {
      const timer = window.setTimeout(() => {
        timers.current.delete(timer);
        try {
          const context = audio.current ??= new AudioContext();
          void context.resume().then(() => { if (audio.current === context) playCue(context, kind); }).catch(() => {});
          const voiceTimer = window.setTimeout(() => {
            timers.current.delete(voiceTimer);
            speakCue(kind);
          }, 710);
          timers.current.add(voiceTimer);
        } catch { /* Audio hardware is optional for the workspace. */ }
      }, index * 2250);
      timers.current.add(timer);
    });
  }, [snapshot, ready, muted, role]);

  return {
    muted,
    toggle: () => {
      const next = !muted;
      setMuted(next);
      try { localStorage.setItem(muteKey, String(next)); } catch { /* Session preference still applies. */ }
    },
  };
}
