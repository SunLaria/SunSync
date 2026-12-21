import React, { useEffect } from 'react';
import { Download, X } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';

interface ImageLightboxProps {
  src: string | null;
  onClose: () => void;
  onDownload?: (src: string) => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({ src, onClose, onDownload }) => {
  const isHe = useAppStore((s) => s.settings.language === 'he');
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [src, onClose]);

  if (!src) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm animate-pop-in"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white transition hover:bg-white/20"
        title={isHe ? 'סגור' : 'Close'}
      >
        <X className="h-5 w-5" />
      </button>
      {onDownload && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onDownload(src);
          }}
          className="absolute left-4 top-4 inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-2 text-xs font-medium text-white transition hover:bg-white/20"
        >
          <Download className="h-4 w-4" />
          <span>{isHe ? 'שמור למכשיר' : 'Save to device'}</span>
        </button>
      )}
      <img
        src={src}
        alt="Screenshot preview"
        className="max-h-[90vh] max-w-[92vw] rounded-xl border border-white/15 object-contain shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
};
