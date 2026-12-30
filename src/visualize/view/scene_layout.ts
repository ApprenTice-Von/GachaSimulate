// Shared design coordinates for the scene and its chart previews.
export const CDF_CHART_SIZE = { width: 2800, height: 1400 } as const;

// v3 recessed-well plot margins: left + y_axis = 196, top = 236, bottom + x_axis = 174.
// Right margin (148) leaves generous room for 5%/95% reference labels inside the recessed well.
export const CDF_CHART_MARGIN = { top: 236, right: 148, bottom: 54, left: 88 };
export const CDF_X_AXIS_HEIGHT = 120;
export const CDF_Y_AXIS_WIDTH = 108;
export const CDF_PLOT_SIZE = {
  width:
    CDF_CHART_SIZE.width -
    CDF_CHART_MARGIN.left -
    CDF_CHART_MARGIN.right -
    CDF_Y_AXIS_WIDTH,
  height:
    CDF_CHART_SIZE.height -
    CDF_CHART_MARGIN.top -
    CDF_CHART_MARGIN.bottom -
    CDF_X_AXIS_HEIGHT,
};

// Keep marker labels cleanly inside the recessed plot well (well starts at origin_y + 132).
export const CDF_MARKER_LABEL_TOP = 152;
