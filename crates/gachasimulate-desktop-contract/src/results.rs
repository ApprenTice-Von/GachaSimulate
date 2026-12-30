use std::fmt;
use std::io::{self, Write};

use serde::{de, Deserialize, Deserializer, Serialize};

use crate::simulation::{deserialize_object_only, safe_filename, MAX_SAFE_JSON_INTEGER};
use crate::{Analysis, DesktopError, DesktopErrorCode};

pub const DISPLAY_CONFIG_VERSION: u32 = 3;
pub const DISPLAY_CONFIG_JSON_BYTE_LIMIT: usize = 16 * 1024 * 1024;
pub const DISPLAY_CONFIG_MAX_BIN_WIDTH: u64 = MAX_SAFE_JSON_INTEGER;

pub const DEFAULT_SUMMARY_NOTE: &str = "MEAN 受极端值影响，P50 表示一半结果不超过该值，P95 表示 95% 结果不超过该值。MIN、MAX 受模拟次数影响，不代表理论极限。";
pub const DEFAULT_HAZARD_NOTE: &str =
    "条件达成率表示此前未达成时在当次或当前区间达成的概率；低幸存样本尾部波动较大。";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DisplayTheme {
    #[default]
    Dark,
    Light,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChartXRange {
    #[default]
    All,
    P995,
    P99,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CdfMarkerMode {
    #[default]
    All,
    Key,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct SummaryChartDisplayConfig {
    pub note: String,
}

impl Default for SummaryChartDisplayConfig {
    fn default() -> Self {
        Self {
            note: DEFAULT_SUMMARY_NOTE.into(),
        }
    }
}

impl<'de> Deserialize<'de> for SummaryChartDisplayConfig {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            note: String,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self { note: fields.note })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct CdfChartDisplayConfig {
    pub note: String,
    pub x_range: ChartXRange,
    pub markers: CdfMarkerMode,
}

impl<'de> Deserialize<'de> for CdfChartDisplayConfig {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            note: String,
            x_range: ChartXRange,
            markers: CdfMarkerMode,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            note: fields.note,
            x_range: fields.x_range,
            markers: fields.markers,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct PmfChartDisplayConfig {
    pub note: String,
    pub bin_width: Option<u64>,
    pub x_range: ChartXRange,
    pub show_reference_lines: bool,
}

impl Default for PmfChartDisplayConfig {
    fn default() -> Self {
        Self {
            note: String::new(),
            bin_width: None,
            x_range: ChartXRange::All,
            show_reference_lines: true,
        }
    }
}

impl<'de> Deserialize<'de> for PmfChartDisplayConfig {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            note: String,
            #[serde(deserialize_with = "deserialize_optional_bin_width")]
            bin_width: Option<u64>,
            x_range: ChartXRange,
            show_reference_lines: bool,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            note: fields.note,
            bin_width: fields.bin_width,
            x_range: fields.x_range,
            show_reference_lines: fields.show_reference_lines,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct HazardChartDisplayConfig {
    pub note: String,
    pub bin_width: Option<u64>,
    pub show_confidence_band: bool,
    pub show_low_sample_tail: bool,
}

impl Default for HazardChartDisplayConfig {
    fn default() -> Self {
        Self {
            note: DEFAULT_HAZARD_NOTE.into(),
            bin_width: None,
            show_confidence_band: true,
            show_low_sample_tail: false,
        }
    }
}

impl<'de> Deserialize<'de> for HazardChartDisplayConfig {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            note: String,
            #[serde(deserialize_with = "deserialize_optional_bin_width")]
            bin_width: Option<u64>,
            show_confidence_band: bool,
            show_low_sample_tail: bool,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            note: fields.note,
            bin_width: fields.bin_width,
            show_confidence_band: fields.show_confidence_band,
            show_low_sample_tail: fields.show_low_sample_tail,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct ChartDisplayConfigs {
    pub summary: SummaryChartDisplayConfig,
    pub cdf: CdfChartDisplayConfig,
    pub pmf: PmfChartDisplayConfig,
    pub hazard: HazardChartDisplayConfig,
}

impl<'de> Deserialize<'de> for ChartDisplayConfigs {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            summary: SummaryChartDisplayConfig,
            cdf: CdfChartDisplayConfig,
            pmf: PmfChartDisplayConfig,
            hazard: HazardChartDisplayConfig,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            summary: fields.summary,
            cdf: fields.cdf,
            pmf: fields.pmf,
            hazard: fields.hazard,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct DisplayFields {
    pub theme: DisplayTheme,
    pub title: String,
    pub subtitle: String,
    pub target: String,
    pub result_item_name: String,
    pub result_item_unit: String,
    pub charts: ChartDisplayConfigs,
}

impl<'de> Deserialize<'de> for DisplayFields {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            theme: DisplayTheme,
            title: String,
            subtitle: String,
            target: String,
            result_item_name: String,
            result_item_unit: String,
            charts: ChartDisplayConfigs,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            theme: fields.theme,
            title: fields.title,
            subtitle: fields.subtitle,
            target: fields.target,
            result_item_name: fields.result_item_name,
            result_item_unit: fields.result_item_unit,
            charts: fields.charts,
        })
    }
}

/// Uses the published DisplayConfig sidecar field names on disk and over IPC.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct DisplayConfig {
    pub display_version: u32,
    pub theme: DisplayTheme,
    pub title: String,
    pub subtitle: String,
    pub target: String,
    pub result_item_name: String,
    pub result_item_unit: String,
    pub charts: ChartDisplayConfigs,
}

impl<'de> Deserialize<'de> for DisplayConfig {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        struct Fields {
            #[serde(deserialize_with = "deserialize_version")]
            display_version: u32,
            theme: DisplayTheme,
            title: String,
            subtitle: String,
            target: String,
            result_item_name: String,
            result_item_unit: String,
            charts: ChartDisplayConfigs,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            display_version: fields.display_version,
            theme: fields.theme,
            title: fields.title,
            subtitle: fields.subtitle,
            target: fields.target,
            result_item_name: fields.result_item_name,
            result_item_unit: fields.result_item_unit,
            charts: fields.charts,
        })
    }
}

impl DisplayConfig {
    pub fn for_missing_sidecar(result_item_name: impl Into<String>) -> Self {
        Self::for_missing_sidecar_with_theme(result_item_name, DisplayTheme::Dark)
    }

    pub fn for_missing_sidecar_with_theme(
        result_item_name: impl Into<String>,
        theme: DisplayTheme,
    ) -> Self {
        Self {
            display_version: DISPLAY_CONFIG_VERSION,
            theme,
            title: "标题待填写".into(),
            subtitle: "副标题待填写".into(),
            target: "目标待填写".into(),
            result_item_name: result_item_name.into(),
            result_item_unit: String::new(),
            charts: ChartDisplayConfigs::default(),
        }
    }

    pub fn from_fields(fields: DisplayFields) -> Self {
        Self {
            display_version: DISPLAY_CONFIG_VERSION,
            theme: fields.theme,
            title: fields.title,
            subtitle: fields.subtitle,
            target: fields.target,
            result_item_name: fields.result_item_name,
            result_item_unit: fields.result_item_unit,
            charts: fields.charts,
        }
    }

    pub fn fields(&self) -> DisplayFields {
        DisplayFields {
            theme: self.theme,
            title: self.title.clone(),
            subtitle: self.subtitle.clone(),
            target: self.target.clone(),
            result_item_name: self.result_item_name.clone(),
            result_item_unit: self.result_item_unit.clone(),
            charts: self.charts.clone(),
        }
    }

    /// Validates the fields and the size of the compact UTF-8 JSON to be saved.
    pub fn validate(&self) -> Result<(), DesktopError> {
        self.validate_fields()?;
        serde_json::to_writer(ByteCounter::default(), self).map_err(sidecar_error)
    }

    /// Pass the original file bytes so whitespace and JSON escapes count
    /// toward the same size limit applied when reading sidecars.
    pub fn from_sidecar_json(bytes: &[u8]) -> Result<Self, DesktopError> {
        if bytes.len() > DISPLAY_CONFIG_JSON_BYTE_LIMIT {
            return Err(sidecar_error("DisplayConfig sidecar exceeds 16 MiB"));
        }
        if bytes
            .iter()
            .find(|byte| !matches!(byte, b' ' | b'\t' | b'\r' | b'\n'))
            != Some(&b'{')
        {
            return Err(sidecar_error("DisplayConfig sidecar must be a JSON object"));
        }
        let display: Self = serde_json::from_slice(bytes).map_err(sidecar_error)?;
        display.validate_fields()?;
        Ok(display)
    }

    fn validate_fields(&self) -> Result<(), DesktopError> {
        if self.display_version != DISPLAY_CONFIG_VERSION {
            return Err(sidecar_error("display_version must be 3"));
        }
        if self.result_item_name.is_empty() {
            return Err(sidecar_error("result_item_name must be non-empty"));
        }
        validate_bin_width("charts.pmf.bin_width", self.charts.pmf.bin_width)?;
        validate_bin_width("charts.hazard.bin_width", self.charts.hazard.bin_width)?;
        Ok(())
    }
}

fn validate_bin_width(field: &str, value: Option<u64>) -> Result<(), DesktopError> {
    if let Some(width) = value {
        if !(1..=DISPLAY_CONFIG_MAX_BIN_WIDTH).contains(&width) {
            return Err(sidecar_error(format!(
                "{field} must be a safe positive integer in 1..={DISPLAY_CONFIG_MAX_BIN_WIDTH}"
            )));
        }
    }
    Ok(())
}

fn sidecar_error(error: impl ToString) -> DesktopError {
    DesktopError::new(DesktopErrorCode::Sidecar, error.to_string())
}

fn deserialize_version<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    // JSON Schema treats 3 and 3.0 as the same integer.
    let number = f64::deserialize(deserializer)?;
    if number.fract() == 0.0 && (0.0..=f64::from(u32::MAX)).contains(&number) {
        Ok(number as u32)
    } else {
        Err(de::Error::custom(
            "display_version must be an unsigned integer",
        ))
    }
}

fn deserialize_optional_bin_width<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u64>, D::Error> {
    struct BinWidth(u64);

    impl<'de> Deserialize<'de> for BinWidth {
        fn deserialize<D2>(deserializer: D2) -> Result<Self, D2::Error>
        where
            D2: Deserializer<'de>,
        {
            struct BinWidthVisitor;

            impl<'de> de::Visitor<'de> for BinWidthVisitor {
                type Value = u64;

                fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                    formatter.write_str("a safe positive integer in 1..=9007199254740991")
                }

                fn visit_u64<E>(self, value: u64) -> Result<Self::Value, E>
                where
                    E: de::Error,
                {
                    if (1..=DISPLAY_CONFIG_MAX_BIN_WIDTH).contains(&value) {
                        Ok(value)
                    } else {
                        Err(E::custom(
                            "bin_width must be a safe positive integer in 1..=9007199254740991",
                        ))
                    }
                }

                fn visit_i64<E>(self, value: i64) -> Result<Self::Value, E>
                where
                    E: de::Error,
                {
                    if value >= 1 && (value as u64) <= DISPLAY_CONFIG_MAX_BIN_WIDTH {
                        Ok(value as u64)
                    } else {
                        Err(E::custom(
                            "bin_width must be a safe positive integer in 1..=9007199254740991",
                        ))
                    }
                }

                fn visit_f64<E>(self, value: f64) -> Result<Self::Value, E>
                where
                    E: de::Error,
                {
                    if value.is_finite()
                        && value.fract() == 0.0
                        && value >= 1.0
                        && value <= DISPLAY_CONFIG_MAX_BIN_WIDTH as f64
                    {
                        Ok(value as u64)
                    } else {
                        Err(E::custom(
                            "bin_width must be a safe positive integer in 1..=9007199254740991",
                        ))
                    }
                }
            }

            deserializer.deserialize_any(BinWidthVisitor).map(BinWidth)
        }
    }

    Option::<BinWidth>::deserialize(deserializer).map(|value| value.map(|width| width.0))
}

#[derive(Default)]
struct ByteCounter(usize);

impl Write for ByteCounter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > DISPLAY_CONFIG_JSON_BYTE_LIMIT - self.0 {
            return Err(io::Error::other("DisplayConfig sidecar exceeds 16 MiB"));
        }
        self.0 += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// A candidate leaves the existing active result intact until the frontend
/// builds curve data and confirms this session ID.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResultCandidateSession {
    pub session_id: String,
    pub filename: String,
    pub fields: DisplayFields,
    pub analysis: Analysis,
    pub display: DisplayConfig,
}

impl ResultCandidateSession {
    /// Validates session identity and display fields without re-validating an
    /// already-checked `Analysis`.
    pub fn validate_session_and_display(&self) -> Result<(), DesktopError> {
        if self.session_id.is_empty() || !safe_filename(&self.filename) {
            return Err(DesktopError::invalid_request(
                "Invalid result candidate identity",
            ));
        }
        self.display.validate()?;
        if self.fields != self.display.fields() {
            return Err(DesktopError::invalid_request(
                "Result candidate fields differ from display",
            ));
        }
        Ok(())
    }

    pub fn validate(&self) -> Result<(), DesktopError> {
        self.validate_session_and_display()?;
        self.analysis
            .validate()
            .map_err(|error| DesktopError::new(DesktopErrorCode::Analysis, error.to_string()))?;
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmResultSessionRequest {
    pub session_id: String,
}

impl<'de> Deserialize<'de> for ConfirmResultSessionRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Fields {
            session_id: String,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            session_id: fields.session_id,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfirmResultSessionResponse {
    pub confirmed: bool,
    pub active_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveResultFieldsRequest {
    pub session_id: String,
    pub fields: DisplayFields,
}

impl<'de> Deserialize<'de> for SaveResultFieldsRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Fields {
            session_id: String,
            fields: DisplayFields,
        }

        let fields: Fields = deserialize_object_only(deserializer)?;
        Ok(Self {
            session_id: fields.session_id,
            fields: fields.fields,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedResultFields {
    pub session_id: String,
    pub display: DisplayConfig,
}
