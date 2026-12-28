import { useEffect } from 'react';

export interface UseStudioShortcutsParams {
  currentTimeRef: { current: number };
  selectedClipIdRef: { current: string | null };
  selectedFxIdRef: { current: string | null };
  previewVolumeRef: { current: number };
  handleAddBeatMarker: () => void;
  handleChangePreviewVolume: (vol: number) => void;
  handleDuplicateClip: (clipId: string) => void;
  handleDuplicateFxOverlay: (fxId: string) => void;
  handleRedo: () => void;
  handleRippleDeleteSelected: () => void;
  handleSeekAbsolute: (sec: number) => void;
  handleSetTrimEnd: (sec: number) => void;
  handleSetTrimStart: (sec: number) => void;
  handleSplitClipAtPlayhead: () => void;
  handleStepFrame: (deltaFrames: -1 | 1) => void;
  handleTogglePlay: () => void;
  handleTogglePreviewMute: () => void;
  handleUndo: () => void;
}

/**
 * Registers global studio keyboard shortcuts while ignoring text inputs and interactive controls.
 */
export function useStudioShortcuts({
  currentTimeRef,
  selectedClipIdRef,
  selectedFxIdRef,
  previewVolumeRef,
  handleAddBeatMarker,
  handleChangePreviewVolume,
  handleDuplicateClip,
  handleDuplicateFxOverlay,
  handleRedo,
  handleRippleDeleteSelected,
  handleSeekAbsolute,
  handleSetTrimEnd,
  handleSetTrimStart,
  handleSplitClipAtPlayhead,
  handleStepFrame,
  handleTogglePlay,
  handleTogglePreviewMute,
  handleUndo,
}: UseStudioShortcutsParams) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      const isInteractiveControl = Boolean(
        target?.closest(
          'button, a, [role="slider"], [role="button"], [role="menuitem"], [role="option"]'
        )
      );

      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyY') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyD') {
        e.preventDefault();
        if (selectedFxIdRef.current) {
          handleDuplicateFxOverlay(selectedFxIdRef.current);
        } else if (selectedClipIdRef.current) {
          handleDuplicateClip(selectedClipIdRef.current);
        }
        return;
      }
      if (e.code === 'Space') {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleTogglePlay();
        return;
      }
      if (e.code === 'KeyS' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleSplitClipAtPlayhead();
        return;
      }
      if (e.code === 'KeyI' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleSetTrimStart(currentTimeRef.current);
        return;
      }
      if (e.code === 'KeyO' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleSetTrimEnd(currentTimeRef.current);
        return;
      }
      if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        if (e.shiftKey) {
          handleTogglePreviewMute();
        } else {
          handleAddBeatMarker();
        }
        return;
      }
      if (e.code === 'Comma' && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleStepFrame(-1);
        return;
      }
      if (e.code === 'Period' && !e.altKey) {
        if (isInteractiveControl) return;
        e.preventDefault();
        handleStepFrame(1);
        return;
      }
      if ((e.code === 'Delete' || e.code === 'Backspace') && !isInteractiveControl) {
        e.preventDefault();
        handleRippleDeleteSelected();
        return;
      }
      if (e.code === 'ArrowLeft') {
        if (target?.closest('[role="slider"]')) return;
        e.preventDefault();
        handleSeekAbsolute(currentTimeRef.current - (e.shiftKey ? 2.0 : 0.5));
        return;
      }
      if (e.code === 'ArrowRight') {
        if (target?.closest('[role="slider"]')) return;
        e.preventDefault();
        handleSeekAbsolute(currentTimeRef.current + (e.shiftKey ? 2.0 : 0.5));
        return;
      }
      if (e.code === 'ArrowUp' && !isInteractiveControl) {
        e.preventDefault();
        handleChangePreviewVolume(Number((previewVolumeRef.current + 0.05).toFixed(2)));
        return;
      }
      if (e.code === 'ArrowDown' && !isInteractiveControl) {
        e.preventDefault();
        handleChangePreviewVolume(Number((previewVolumeRef.current - 0.05).toFixed(2)));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentTimeRef,
    handleAddBeatMarker,
    handleChangePreviewVolume,
    handleDuplicateClip,
    handleDuplicateFxOverlay,
    handleRedo,
    handleRippleDeleteSelected,
    handleSeekAbsolute,
    handleSetTrimEnd,
    handleSetTrimStart,
    handleSplitClipAtPlayhead,
    handleStepFrame,
    handleTogglePlay,
    handleTogglePreviewMute,
    handleUndo,
    previewVolumeRef,
    selectedClipIdRef,
    selectedFxIdRef,
  ]);
}
