import { useMemo, useRef, type MutableRefObject, type RefObject } from 'react';
import type Konva from 'konva';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { resolveCanvasResolution } from '../../constants/canvasResolutions';
import type { RasterPolicy } from '../../utils/photoRaster';
import { useAdaptiveRaster } from './useAdaptiveRaster';

interface CanvasRasterPolicyOptions {
  stageRef: RefObject<Konva.Stage>;
  scrollContainerRef: RefObject<HTMLDivElement>;
  zoomLevel: number;
  scale: number;
}

export function useCanvasRasterPolicy({
  stageRef,
  scrollContainerRef,
  zoomLevel,
  scale,
}: CanvasRasterPolicyOptions): MutableRefObject<RasterPolicy> {
  // Canvas working resolution — how sharp photos look on-canvas (Konva cache
  // density; see utils/photoRaster). Independent of design coords + export.
  const canvasResolutionKey = usePreferencesStore((s) => s.preferences.canvasResolution);
  const rasterSetting = useMemo(
    () => resolveCanvasResolution(canvasResolutionKey),
    [canvasResolutionKey]
  );

  // Live photo-raster policy, read by every photo at cache time and by the
  // adaptive-raster queue. A ref (not props) so zoom never re-renders photos.
  const rasterPolicyRef = useRef<RasterPolicy>({
    setting: rasterSetting,
    zoom: zoomLevel,
    scale,
    devicePixelRatio: window.devicePixelRatio || 1,
  });
  rasterPolicyRef.current = {
    setting: rasterSetting,
    zoom: zoomLevel,
    scale,
    devicePixelRatio: window.devicePixelRatio || 1,
  };
  useAdaptiveRaster({
    stageRef,
    scrollContainerRef,
    policyRef: rasterPolicyRef,
    zoomLevel,
    scale,
    settingKey: canvasResolutionKey,
  });

  return rasterPolicyRef;
}
