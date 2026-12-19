import type { Project } from '../types';
import { useCropStore } from './cropStore';
import { useProjectStore } from './projectStore';

/**
 * Call right before an action writes the whole project (history + disk).
 *
 * During crop mode the cropping element's live state holds TRANSIENT framing
 * (committed on Apply, discarded on Cancel). Any whole-project write taken
 * now would bake it into an undo snapshot and onto disk, so the crop is
 * cancelled first and the restored project is returned for the write.
 * Outside crop mode this is just a read of the current project.
 *
 * Call it AFTER the action's own early-return guards, so an action that ends
 * up doing nothing doesn't throw away the user's crop.
 */
export function settleCropForProjectWrite(): Project | null {
  useCropStore.getState().cancelCropMode();
  return useProjectStore.getState().project;
}
