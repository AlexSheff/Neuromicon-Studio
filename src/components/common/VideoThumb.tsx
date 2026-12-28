import { Film } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import {
  buildThumbnailCacheKey,
  getMemoryThumbnail,
  requestVideoThumbnail,
} from '../../utils/thumbnailCache';

interface VideoThumbProps {
  fileName: string;
  fileSize?: number;
  width?: number;
  height?: number;
  videoDuration?: number;
  url: string;
  seekSec?: number;
  className?: string;
}

/**
 * Displays a cached JPEG thumbnail for a video bin item instead of mounting
 * a live <video> element per card, avoiding WebMediaPlayer decoder exhaustion.
 */
export const VideoThumb: React.FC<VideoThumbProps> = React.memo(
  ({ fileName, fileSize, width, height, videoDuration, url, seekSec = 0.2, className = '' }) => {
    const cacheKey = buildThumbnailCacheKey({
      kind: 'video',
      fileName,
      fileSize,
      width,
      height,
      videoDuration,
    });
    const [thumbUrl, setThumbUrl] = useState<string | null>(() => getMemoryThumbnail(cacheKey));

    useEffect(() => {
      const mem = getMemoryThumbnail(cacheKey);
      if (mem) {
        setThumbUrl(mem);
        return;
      }
      let cancelled = false;
      requestVideoThumbnail(cacheKey, url, seekSec, 112).then((dataUrl) => {
        if (!cancelled && dataUrl) {
          setThumbUrl(dataUrl);
        }
      });
      return () => {
        cancelled = true;
      };
    }, [cacheKey, seekSec, url]);

    if (thumbUrl) {
      return (
        <img
          src={thumbUrl}
          alt={fileName}
          loading="lazy"
          decoding="async"
          className={className || 'w-full h-full object-cover pointer-events-none'}
        />
      );
    }

    return <Film className="w-4 h-4 text-gray-500 pointer-events-none" aria-hidden="true" />;
  }
);
