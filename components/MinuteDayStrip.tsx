'use client';

import {useLanguage} from '@/components/FunnelPreferences';

/** A small line in the top bar: The World's Minute Day, every 21st. It names no single event, so it never goes out of date. */
export default function MinuteDayStrip() {
  const tr=useLanguage()==='tr';
  const href=tr?'https://roama.tech/tr/events?utm_source=signalquest':'https://roama.tech/events?utm_source=signalquest';
  return <a className="signal-strip" href={href}>
    <span>{tr?'Her ayın 21’i':'Every 21st'}</span>
    <span className="signal-strip-long"> · {tr?'senin saatinle 18:00':'6 PM your time'} · The World’s Minute Day · <u>roama.tech/events</u></span>
    <span className="signal-strip-short"> · Minute Day</span>
    <span aria-hidden="true"> ↗</span>
  </a>;
}
