import { useCallback, type RefObject } from 'react';
import type Konva from 'konva';
import type { Element } from '../../types';
import { getRotatedBounds } from '../../utils/coordinates';
import { getDesignPointer } from '../../utils/canvasViewport';
import { getSlideIndex, getSlideIndexFromCenter } from '../../utils/slideUtils';

interface CanvasSelectionClicksOptions {
  stageRef: RefObject<Konva.Stage>;
  elementMap: Map<string, Element>;
  slideWidth: number;
  numSlides: number;
  selectElement: (id: string | null) => void;
  setCurrentSlide: (index: number) => void;
}

/** Selection by click; each click also makes the clicked slide current. */
export function useCanvasSelectionClicks({
  stageRef,
  elementMap,
  slideWidth,
  numSlides,
  selectElement,
  setCurrentSlide,
}: CanvasSelectionClicksOptions) {
  // Handle stage click - deselect if clicking empty space
  const handleStageClick = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.target === e.target.getStage()) {
      selectElement(null);
      // Update current slide based on click position
      const pointer = getDesignPointer(stageRef.current);
      if (pointer) {
        const slideIndex = getSlideIndex(pointer.x, slideWidth);
        if (slideIndex >= 0 && slideIndex < numSlides) {
          setCurrentSlide(slideIndex);
        }
      }
    }
  }, [selectElement, slideWidth, numSlides, setCurrentSlide]);

  const handleElementClick = useCallback((elementId: string, e: Konva.KonvaEventObject<MouseEvent>) => {
    e.cancelBubble = true;
    selectElement(elementId);

    // Update current slide based on element position
    const element = elementMap.get(elementId);
    if (element) {
      const eb = getRotatedBounds(element.x, element.y, element.width, element.height, element.rotation);
      const slideIndex = getSlideIndexFromCenter(eb.x, eb.width, slideWidth);
      if (slideIndex >= 0 && slideIndex < numSlides) {
        setCurrentSlide(slideIndex);
      }
    }
  }, [selectElement, elementMap, slideWidth, numSlides, setCurrentSlide]);

  return { handleStageClick, handleElementClick };
}
