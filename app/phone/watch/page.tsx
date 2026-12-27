import TvWatch from '@/app/tv/watch/page';

export default function PhoneWatch() {
  return (
    <div className="[&_[data-tv-controls]]:px-4 [&_[data-tv-row]>div>div]:hidden">
      <TvWatch />
    </div>
  );
}
