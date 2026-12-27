//! From the code that the page runs to the file it was made from. The page writes the map, so
//! anything unexpected in it reads as no position.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SourceMap {
    mappings: String,
    #[serde(default)]
    sources_content: Vec<Option<String>>,
}

/// The text of the source, with the line and the column in it, behind a position of `script`.
/// Lines and columns start at one.
pub(super) fn original_position(script: &str, line: u32, column: u32) -> Option<(String, u32, u32)> {
    let (_, data) = script.rsplit_once("//# sourceMappingURL=data:application/json;")?;
    let encoded = data.split_once("base64,")?.1.split_whitespace().next()?;
    let map: SourceMap = serde_json::from_slice(&STANDARD.decode(encoded).ok()?).ok()?;
    // All but the generated column go on from the previous line.
    let (mut source, mut source_line, mut source_column) = (0, 0, 0);
    let mut found = None;
    for (row, segments) in (1..=line).zip(map.mappings.split(';')) {
        let mut generated = 0;
        for segment in segments.split(',').filter(|segment| !segment.is_empty()) {
            let fields = numbers(segment)?;
            generated += fields[0];
            if let [_, a, b, c, ..] = fields[..] {
                source += a;
                source_line += b;
                source_column += c;
            }
            if row == line && generated < i64::from(column) {
                found = (fields.len() > 1).then_some((source, source_line, source_column));
            }
        }
    }
    let (source, line, column) = found?;
    let text = map.sources_content.into_iter().nth(usize::try_from(source).ok()?)??;
    let position = |zero_based: i64| u32::try_from(zero_based).ok()?.checked_add(1);
    Some((text, position(line)?, position(column)?))
}

/// The numbers of a segment, in base 64 VLQ.
fn numbers(segment: &str) -> Option<Vec<i64>> {
    let (mut fields, mut value, mut shift) = (Vec::with_capacity(5), 0, 0);
    for byte in segment.bytes() {
        let digit = i64::from(match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        });
        // No position needs more than 32 bits.
        if shift > 30 {
            return None;
        }
        value |= (digit & 31) << shift;
        if digit & 32 != 0 {
            shift += 5;
            continue;
        }
        fields.push(if value & 1 == 1 { -(value >> 1) } else { value >> 1 });
        (value, shift) = (0, 0);
    }
    (shift == 0 && matches!(fields.len(), 1 | 4 | 5)).then_some(fields)
}

/// Where a line of `before` is in `after`. An edited line, or one that repeats in an edited
/// part, is nowhere.
pub(super) fn current_line(before: &str, after: &str, line: u32) -> Option<u32> {
    let before: Vec<_> = before.lines().collect();
    let after: Vec<_> = after.lines().collect();
    let index = usize::try_from(line).ok()?.checked_sub(1)?;
    let text = before.get(index)?;
    let same = |pairs: &mut dyn Iterator<Item = (&&str, &&str)>| pairs.take_while(|(a, b)| a == b).count();
    if index < same(&mut before.iter().zip(&after)) {
        return Some(line);
    }
    let below = before.len() - index;
    if below <= same(&mut before.iter().rev().zip(after.iter().rev())) {
        return u32::try_from(after.len() - below + 1).ok();
    }
    let only = |lines: &[&str]| {
        let mut places = lines.iter().enumerate().filter(|(_, other)| *other == text);
        places.next().filter(|_| places.next().is_none()).map(|(place, _)| place)
    };
    only(&before)?;
    u32::try_from(only(&after)? + 1).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: &str = "type A = {\n  b: string;\n};\nexport const C = ({ b }: A) => (\n  <p>\n    <i>{b}</i>\n  </p>\n);\n";

    fn script(mappings: &str, contents: &str) -> String {
        let map = format!(r#"{{"version":3,"sources":["C.tsx"],"sourcesContent":{contents},"mappings":"{mappings}"}}"#);
        format!("one\ntwo\n//# sourceMappingURL=data:application/json;base64,{}\n", STANDARD.encode(map))
    }

    #[test]
    fn follows_the_segments_of_a_map_to_the_source() {
        let contents = serde_json::to_string(&[SOURCE]).unwrap();
        // The second line has a segment without a source, then `<p>` at 5:3 and `<i>` at 6:5.
        let code = script("AAAA;A,IAIE,YACE", &contents);
        let at = |line, column| original_position(&code, line, column).map(|(_, line, column)| (line, column));
        assert_eq!(at(1, 1), Some((1, 1)));
        assert_eq!(at(2, 4), None);
        assert_eq!(at(2, 5), Some((5, 3)));
        assert_eq!(at(2, 16), Some((5, 3)));
        assert_eq!(at(2, 17), Some((6, 5)));
        assert_eq!(at(2, 900), Some((6, 5)));
        assert_eq!(at(3, 1), None);
        assert_eq!(original_position(&code, 2, 17).unwrap().0, SOURCE);
    }

    #[test]
    fn reads_only_the_last_map_of_the_script() {
        let contents = serde_json::to_string(&[SOURCE]).unwrap();
        let code = format!("const text = '{}';\n{}", script("AAEA", &contents).trim().replace('\n', " "), script("AACA", &contents));
        assert_eq!(original_position(&code, 1, 1).unwrap().1, 2);
        let charset = script("AACA", &contents).replace("json;base64", "json;charset=utf-8;base64");
        assert_eq!(original_position(&charset, 1, 1).unwrap().1, 2);
    }

    #[test]
    fn a_map_that_cannot_be_read_gives_no_position() {
        let contents = serde_json::to_string(&[SOURCE]).unwrap();
        for mappings in ["", "!", "AA", "AAA", "AAAAAA", "AAAg", "gggggggggggB", "AADA", "AAAD", "ACAA"] {
            assert_eq!(original_position(&script(mappings, &contents), 1, 1), None, "{mappings}");
        }
        assert_eq!(original_position(&script("AAAA", "[null]"), 1, 1), None);
        assert_eq!(original_position(&script("AAAA", "[]"), 1, 1), None);
        for code in ["", "code", "//# sourceMappingURL=C.js.map", "//# sourceMappingURL=data:application/json;base64,e30=",
            "//# sourceMappingURL=data:application/json;base64,%%%"] {
            assert_eq!(original_position(code, 1, 1), None, "{code}");
        }
        assert_eq!(original_position(&script("AAAA", &contents), 0, 1), None);
    }

    #[test]
    fn a_line_that_no_edit_touched_is_found_again() {
        let before = "import a\n\n<ul>\n<li>\n<li>\n</ul>\n<p>end";
        assert_eq!(current_line(before, before, 4), Some(4));
        // Lines above moved it, and lines below did not.
        assert_eq!(current_line(before, "import a\nimport b\n\n<ul>\n<li>\n<li>\n</ul>\n<p>end", 5), Some(6));
        assert_eq!(current_line(before, "import a\n\n<ul>\n<li>\n<li>\n<li>\n</ul>\n<p>end", 4), Some(4));
        assert_eq!(current_line(before, "<ul>\n<li>\n<li>\n</ul>\n<p>end", 7), Some(5));
    }

    #[test]
    fn between_two_edits_only_a_line_that_does_not_repeat_is_found() {
        let before = "import a\n<ul>\n<li>\n<li>\n</ul>\n<p>end";
        let after = "import a\nimport b\n<ul>\n<li>\n<li>\n</ul>\n<p>other";
        assert_eq!(current_line(before, after, 2), Some(3));
        assert_eq!(current_line(before, after, 5), Some(6));
        assert_eq!(current_line(before, after, 3), None);
        assert_eq!(current_line(before, after, 6), None);
        assert_eq!(current_line(before, "", 2), None);
        assert_eq!(current_line(before, before, 0), None);
        assert_eq!(current_line(before, before, 7), None);
    }
}
