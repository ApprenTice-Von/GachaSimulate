use std::collections::HashSet;

use granit_parser::{ErrorKind, Event, Options, Parser, ScalarStyle, Tag};

use crate::source::diagnostic;
use crate::{CompileDiagnostic, YAML_TEXT_LIMIT};

const YAML_TAG_NAMESPACE: &str = "tag:yaml.org,2002:";
const YAML_EXPANDED_TAG_LIMIT: usize = YAML_TEXT_LIMIT;
// A condition can nest both a mapping and a sequence at each condition level.
const YAML_NESTING_LIMIT: usize = 1024;
// Bound the input tree before expansion, including implicit nulls. With aliases
// forbidden, each source node contributes at most two entries to any table
// (stage hit/miss or add/change). Two documents share the u32 index space.
const MAX_SOURCE_NODES: usize = 2 * YAML_TEXT_LIMIT;
const _: () = assert!(4 * MAX_SOURCE_NODES <= u32::MAX as usize);

type NodeId = usize;

pub(crate) struct Document {
    nodes: Vec<Kind>,
    positions: Vec<(usize, usize)>,
    root: NodeId,
}

enum Kind {
    Scalar(Scalar),
    Sequence(Vec<NodeId>),
    Mapping(Vec<(NodeId, NodeId)>),
    Other,
}

impl Kind {
    fn string(&self) -> Option<&str> {
        match self {
            Self::Scalar(Scalar::String(text)) => Some(text),
            _ => None,
        }
    }
}

enum Scalar {
    Null,
    Integer(String),
    Float(String),
    String(String),
    Other,
}

enum CollectionKind {
    Mapping,
    Sequence,
    UnsupportedSequence,
    Ignored,
}

struct Collection {
    position: (usize, usize),
    kind: CollectionKind,
    children: Vec<NodeId>,
}

pub(crate) fn parse(text: &str, path: &str) -> Result<Document, CompileDiagnostic> {
    parse_document(text, path, None)
}

pub(crate) fn parse_document(
    text: &str,
    path: &str,
    ignored_root_field: Option<&str>,
) -> Result<Document, CompileDiagnostic> {
    let error = |message: String| diagnostic(path, message);
    if text.len() > YAML_TEXT_LIMIT {
        return Err(error("must not exceed 1 MiB".into()));
    }
    let mut options = Options::default();
    options.strict_indentation = true;
    options.set_emit_comments(false);
    options.block_nesting_limit = YAML_NESTING_LIMIT;
    options.flow_nesting_limit = YAML_NESTING_LIMIT;
    options.max_directive_bytes = YAML_TEXT_LIMIT;
    options.max_reserved_directive_params = YAML_TEXT_LIMIT;

    let mut positions = Vec::new();
    let mut documents = 0;
    let mut remaining_tag_bytes = YAML_EXPANDED_TAG_LIMIT;
    let mut nodes: Vec<Kind> = Vec::new();
    let mut stack: Vec<Collection> = Vec::new();
    for event in Parser::new_from_str_with_options(text, options) {
        let (event, span) = event.map_err(|err| match err.kind() {
            ErrorKind::UnknownAnchor => error(format!("YAML aliases are not allowed ({err})")),
            _ => error(err.to_string()),
        })?;
        // Keep the ignored field's key for schema validation while consuming
        // the value's parser events without building its nodes.
        let ignore_value = || {
            stack.last().is_some_and(|parent| {
                matches!(parent.kind, CollectionKind::Ignored)
                    || (stack.len() == 1
                        && matches!(parent.kind, CollectionKind::Mapping)
                        && parent.children.len() % 2 == 1
                        && ignored_root_field.is_some_and(|field| {
                            nodes[*parent.children.last().expect("mapping key")].string()
                                == Some(field)
                        }))
            })
        };
        let mut position = (span.start.line(), span.start.col() + 1);
        let kind = match event {
            Event::DocumentStart(_, version) => {
                documents += 1;
                if documents > 1 {
                    return Err(error("must contain a single YAML document".into()));
                }
                if let Some(version) = version.filter(|v| (v.major, v.minor) != (1, 2)) {
                    return Err(error(format!(
                        "unsupported YAML version {}.{} (only YAML 1.2 is supported)",
                        version.major, version.minor
                    )));
                }
                continue;
            }
            Event::Alias(_) => return Err(error("YAML aliases are not allowed".into())),
            Event::Scalar(value, style, _, tag) => {
                check_tag_budget(tag.as_deref(), &mut remaining_tag_bytes, path)?;
                if ignore_value() {
                    Kind::Other
                } else {
                    let scalar =
                        scalar(value.into_owned(), style, tag.as_deref()).ok_or_else(|| {
                            error(format!(
                                "invalid tagged scalar at line {} column {}",
                                span.start.line(),
                                span.start.col() + 1
                            ))
                        })?;
                    Kind::Scalar(scalar)
                }
            }
            Event::MappingStart(_, _, ref tag) | Event::SequenceStart(_, _, ref tag) => {
                let tag = tag.as_deref();
                check_tag_budget(tag, &mut remaining_tag_bytes, path)?;
                if stack.len() == YAML_NESTING_LIMIT {
                    return Err(error("YAML collection depth exceeds 1024".into()));
                }
                let kind = if ignore_value() {
                    CollectionKind::Ignored
                } else {
                    let mapping = matches!(event, Event::MappingStart(..));
                    let expected = if mapping { "map" } else { "seq" };
                    if tag
                        .and_then(Tag::core_suffix)
                        .is_some_and(|tag| tag != expected)
                    {
                        return Err(error(format!("invalid tag for YAML {expected}")));
                    }
                    if mapping {
                        CollectionKind::Mapping
                    } else if matches!(standard_tag(tag).as_deref(), Some("omap" | "pairs" | "set"))
                    {
                        CollectionKind::UnsupportedSequence
                    } else {
                        CollectionKind::Sequence
                    }
                };
                stack.push(Collection {
                    position,
                    kind,
                    children: Vec::new(),
                });
                continue;
            }
            Event::MappingEnd | Event::SequenceEnd => {
                let collection = stack.pop().expect("parser emitted a collection start");
                position = collection.position;
                match collection.kind {
                    CollectionKind::Mapping => {
                        let (entries, remainder) = collection.children.as_chunks::<2>();
                        debug_assert!(remainder.is_empty(), "parser emitted complete pairs");
                        Kind::Mapping(entries.iter().map(|&[key, value]| (key, value)).collect())
                    }
                    CollectionKind::Sequence => Kind::Sequence(collection.children),
                    CollectionKind::UnsupportedSequence | CollectionKind::Ignored => Kind::Other,
                }
            }
            _ => continue,
        };
        if let Some(collection) = stack.last_mut() {
            if matches!(collection.kind, CollectionKind::Ignored) {
                continue;
            }
            collection.children.push(nodes.len());
        }
        if nodes.len() >= MAX_SOURCE_NODES {
            return Err(error("too many YAML nodes".into()));
        }
        positions.push(position);
        nodes.push(kind);
    }
    let root = nodes
        .len()
        .checked_sub(1)
        .filter(|&id| matches!(nodes[id], Kind::Mapping(_)))
        .ok_or_else(|| error("must be a mapping".into()))?;
    Ok(Document {
        nodes,
        root,
        positions,
    })
}

fn check_tag_budget(
    tag: Option<&Tag>,
    remaining: &mut usize,
    path: &str,
) -> Result<(), CompileDiagnostic> {
    let Some(tag) = tag else {
        return Ok(());
    };
    let (prefix, suffix) = tag.parts();
    let len = prefix.len() + suffix.len();
    *remaining = remaining
        .checked_sub(len)
        .ok_or_else(|| diagnostic(path, "expanded YAML tags exceed 1 MiB in total"))?;
    Ok(())
}

fn standard_tag(tag: Option<&Tag>) -> Option<std::borrow::Cow<'_, str>> {
    tag?.suffix_in_namespace(YAML_TAG_NAMESPACE)
}

fn scalar(text: String, style: ScalarStyle, tag: Option<&Tag>) -> Option<Scalar> {
    if let Some(tag) = tag {
        return match tag.core_suffix() {
            Some("null") => is_null(&text).then_some(Scalar::Null),
            Some("bool") => is_boolean(&text).then_some(Scalar::Other),
            Some("int") => {
                integer_parts(&text)?;
                Some(Scalar::Integer(text))
            }
            Some("float") => float(&text, true),
            Some("map" | "seq") => None,
            _ => match standard_tag(Some(tag)).as_deref() {
                Some("binary" | "timestamp" | "set" | "omap" | "pairs" | "merge") => {
                    Some(Scalar::Other)
                }
                _ => Some(Scalar::String(text)),
            },
        };
    }
    if style != ScalarStyle::Plain {
        return Some(Scalar::String(text));
    }
    if is_null(&text) {
        Some(Scalar::Null)
    } else if is_boolean(&text) {
        Some(Scalar::Other)
    } else if integer_parts(&text).is_some() {
        Some(Scalar::Integer(text))
    } else if let Some(value) = float(&text, false) {
        Some(value)
    } else {
        Some(Scalar::String(text))
    }
}

fn is_null(text: &str) -> bool {
    matches!(text, "" | "~" | "null" | "Null" | "NULL")
}

fn is_boolean(text: &str) -> bool {
    matches!(text, "true" | "True" | "TRUE" | "false" | "False" | "FALSE")
}

fn digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())
}

fn integer_parts(text: &str) -> Option<(bool, u32, &str)> {
    if let Some(body) = text.strip_prefix("0x") {
        return (!body.is_empty() && body.bytes().all(|b| b.is_ascii_hexdigit()))
            .then_some((false, 16, body));
    }
    if let Some(body) = text.strip_prefix("0o") {
        return (!body.is_empty() && body.bytes().all(|b| matches!(b, b'0'..=b'7')))
            .then_some((false, 8, body));
    }
    let body = text.strip_prefix(['+', '-']).unwrap_or(text);
    digits(body).then_some((text.starts_with('-'), 10, body))
}

fn float(text: &str, explicit: bool) -> Option<Scalar> {
    let body = text.strip_prefix(['+', '-']).unwrap_or(text);
    if matches!(body, ".inf" | ".Inf" | ".INF") {
        return Some(Scalar::Other);
    }
    if matches!(text, ".nan" | ".NaN" | ".NAN") {
        return Some(Scalar::Other);
    }

    let (mantissa, exponent) = body
        .split_once(['e', 'E'])
        .map_or((body, None), |(m, e)| (m, Some(e)));
    if let Some(exponent) = exponent {
        if !digits(exponent.strip_prefix(['+', '-']).unwrap_or(exponent)) {
            return None;
        }
    }
    let (whole, fractional) = mantissa
        .split_once('.')
        .map_or((mantissa, None), |(w, f)| (w, Some(f)));
    if whole.is_empty() && fractional.is_none_or(str::is_empty)
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || fractional.is_some_and(|part| !part.bytes().all(|b| b.is_ascii_digit()))
        || !(explicit || exponent.is_some() || fractional.is_some())
    {
        return None;
    }
    Some(Scalar::Float(text.into()))
}

#[derive(Clone, Copy)]
pub(crate) struct Value<'a> {
    document: &'a Document,
    id: NodeId,
}

#[derive(Clone, Copy)]
pub(crate) struct Mapping<'a> {
    document: &'a Document,
    pairs: &'a [(NodeId, NodeId)],
}

impl Document {
    // Resolve a diagnostic only on failure. A missing field points to its owner.
    pub(crate) fn locate(&self, mut error: CompileDiagnostic) -> CompileDiagnostic {
        let mut node = self.root;
        for field in error
            .path
            .split(['.', '[', ']'])
            .skip(1)
            .filter(|s| !s.is_empty())
        {
            let next = match &self.nodes[node] {
                Kind::Mapping(entries) => entries
                    .iter()
                    .find_map(|&(k, v)| (self.nodes[k].string() == Some(field)).then_some(v)),
                Kind::Sequence(values) => field
                    .parse::<usize>()
                    .ok()
                    .and_then(|i| values.get(i).copied()),
                _ => None,
            };
            let Some(next) = next else { break };
            node = next;
        }
        let (line, column) = self.positions[node];
        error
            .message
            .push_str(&format!(" at line {line} column {column}"));
        error
    }

    pub(crate) fn root(&self) -> Value<'_> {
        self.value(self.root)
    }

    fn value(&self, id: NodeId) -> Value<'_> {
        Value { document: self, id }
    }
}

impl<'a> Value<'a> {
    fn kind(self) -> Option<&'a Kind> {
        self.document.nodes.get(self.id)
    }

    pub(crate) fn is_present(self) -> bool {
        self.kind().is_some()
    }

    pub(crate) fn is_null(self) -> bool {
        matches!(self.kind(), None | Some(Kind::Scalar(Scalar::Null)))
    }

    pub(crate) fn string(self) -> Option<&'a str> {
        self.kind()?.string()
    }

    pub(crate) fn integer(self) -> Option<i64> {
        match self.kind()? {
            Kind::Scalar(Scalar::Integer(text)) => {
                let (negative, radix, body) = integer_parts(text)?;
                let amount = u64::from_str_radix(body, radix).ok()?;
                if negative {
                    i64::try_from(-i128::from(amount)).ok()
                } else {
                    i64::try_from(amount).ok()
                }
            }
            _ => None,
        }
    }

    pub(crate) fn number(self) -> Option<f64> {
        match self.kind()? {
            Kind::Scalar(Scalar::Integer(text)) => {
                let (_, radix, body) = integer_parts(text)?;
                if radix == 10 {
                    return text.parse().ok();
                }
                u128::from_str_radix(body, radix)
                    .ok()
                    .map(|value| value as f64)
            }
            Kind::Scalar(Scalar::Float(text)) => text.parse().ok(),
            _ => None,
        }
    }

    pub(crate) fn list(self) -> Option<impl ExactSizeIterator<Item = Value<'a>>> {
        let Kind::Sequence(ids) = self.kind()? else {
            return None;
        };
        Some(ids.iter().map(move |&id| self.document.value(id)))
    }
}

pub(crate) fn mapping<'a>(value: Value<'a>, path: &str) -> Result<Mapping<'a>, CompileDiagnostic> {
    let Some(Kind::Mapping(pairs)) = value.kind() else {
        return Err(diagnostic(path, "must be a mapping"));
    };
    let mut names = HashSet::new();
    for &(key, _) in pairs {
        let name = value
            .document
            .value(key)
            .string()
            .ok_or_else(|| diagnostic(path, "mapping keys must be strings"))?;
        if !names.insert(name) {
            return Err(diagnostic(path, format!("duplicate schema field: {name}")));
        }
    }
    Ok(Mapping {
        document: value.document,
        pairs,
    })
}

impl<'a> Mapping<'a> {
    pub(crate) fn entries(self) -> impl ExactSizeIterator<Item = (&'a str, Value<'a>)> {
        self.pairs.iter().map(move |&(key, value)| {
            (
                self.document.value(key).string().expect("validated key"),
                self.document.value(value),
            )
        })
    }

    pub(crate) fn get(self, field: &str) -> Value<'a> {
        self.entries()
            .find_map(|(key, value)| (key == field).then_some(value))
            .unwrap_or_else(|| self.document.value(usize::MAX))
    }
}
