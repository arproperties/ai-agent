import { ArrowDownUp } from 'lucide-react';

// The one button that turns a list by date round: newest first, or oldest first.
export default function DateOrder({ newest, onChange, className = '' }) {
  return (
    <button type="button" onClick={() => onChange(!newest)} title={newest ? 'Show the oldest first' : 'Show the newest first'}
      className={`flex shrink-0 items-center gap-1.5 rounded-full border border-stroke px-3.5 py-2 text-sm text-mute hover:bg-white/5 hover:text-txt ${className}`}>
      <ArrowDownUp size={14} /> {newest ? 'Newest first' : 'Oldest first'}
    </button>
  );
}
