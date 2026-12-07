//! Column widths and merged cells, read out of a legacy .xls.
//!
//! calamine gives this module the cell values but not the geometry: merged ranges and
//! column widths live in the binary Workbook stream, and its unified API has no XLS
//! equivalent of the OOXML readers' merge list. Without them the grid drew a merged
//! header as separate cells and every column at the same default width — the two things
//! that made a real courseware sheet look wrong even once its values were read.
//!
//! This is not a spreadsheet parser. It walks the compound file to one stream, then
//! scans that stream for three record types (BOUNDSHEET, COLINFO, MERGEDCELLS) and
//! ignores everything else. Values still come from calamine, so there is one reader of
//! cell contents and the risk of the two disagreeing about a value is nil.
//!
//! Every read is bounds-checked and every list is capped. A corrupt or hostile file must
//! cost a fallback to no geometry, never a panic and never an unbounded allocation.

use std::path::Path;

use crate::spreadsheet::{characters_to_pixels, ColWidth, MergedRegion};

/// Records that may be collected from one stream.
///
/// A real sheet has hundreds; a file claiming millions is not a sheet this app is going to
/// draw faithfully, and the cap keeps a malformed length field from allocating for it.
const MAX_MERGES: usize = 20_000;
const MAX_COLUMNS: usize = 4096;

/// The largest .xls this will look inside. The format itself cannot exceed 4 GB, and
/// reading a file this app would not open anyway is wasted work.
const MAX_BYTES: u64 = 512 * 1024 * 1024;

/// Compound-file sector markers.
const END_OF_CHAIN: u32 = 0xffff_fffe;
const FREE_SECTOR: u32 = 0xffff_ffff;

/// BIFF record ids this module reads.
const BOF: u16 = 0x0809;
const BOUNDSHEET: u16 = 0x0085;
const COLINFO: u16 = 0x007d;
const MERGEDCELLS: u16 = 0x00e5;
const ROW: u16 = 0x0208;

/// What a worksheet states about its own layout.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct XlsGeometry {
    pub merges: Vec<MergedRegion>,
    pub widths: Vec<ColWidth>,
    /// Authored row heights, in CSS pixels.
    pub heights: Vec<RowHeight>,
}

/// One row's height as the file states it.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowHeight {
    pub row: u32,
    pub height: f64,
}

/// Twips per CSS pixel.
///
/// A twip is 1/20 of a point and a CSS pixel is 1/96 inch, so one pixel is 15 twips. This
/// is the same conversion the column widths use, kept next to its own use so the two
/// cannot drift apart.
pub const TWIPS_PER_PX: f64 = 15.0;

/// Read the geometry of one named sheet, or nothing.
///
/// Returns an empty value rather than an error for every failure: a sheet whose geometry
/// cannot be read still has its values, and losing the widths is a cosmetic loss next to
/// refusing to open the file.
pub fn read(path: &Path, sheet_name: &str) -> XlsGeometry {
    let Ok(meta) = std::fs::metadata(path) else {
        return XlsGeometry::default();
    };
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return XlsGeometry::default();
    }
    let Ok(bytes) = std::fs::read(path) else {
        return XlsGeometry::default();
    };
    read_bytes(&bytes, sheet_name)
}

/// The testable half: geometry from the bytes of a compound file.
pub fn read_bytes(bytes: &[u8], sheet_name: &str) -> XlsGeometry {
    let Some(workbook) = compound_stream(bytes, &["Workbook", "Book"]) else {
        return XlsGeometry::default();
    };
    scan(&workbook, sheet_name)
}

// ------------------------------------------------------------------ compound file

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    bytes.get(at..at + 2).map(|slice| u16::from_le_bytes([slice[0], slice[1]]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    bytes.get(at..at + 4).map(|slice| u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn u64_at(bytes: &[u8], at: usize) -> Option<u64> {
    bytes
        .get(at..at + 8)
        .map(|slice| u64::from_le_bytes([slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7]]))
}

/// A sector's byte range, or None when the sector is past the end of the file.
fn sector_range(sector: u32, sector_size: usize, len: usize) -> Option<(usize, usize)> {
    let start = (sector as usize).checked_add(1)?.checked_mul(sector_size)?;
    let end = start.checked_add(sector_size)?;
    (end <= len).then_some((start, end))
}

/// Walk a sector chain into one buffer.
///
/// `limit` bounds the output: a chain that loops or that points at the same sector twice
/// is stopped by seeing a sector it has already visited, not by running out of memory.
fn chain(bytes: &[u8], fat: &[u32], start: u32, sector_size: usize, limit: usize) -> Vec<u8> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut sector = start;
    while sector != END_OF_CHAIN && sector != FREE_SECTOR {
        if !seen.insert(sector) {
            break;
        }
        let Some((from, to)) = sector_range(sector, sector_size, bytes.len()) else {
            break;
        };
        out.extend_from_slice(&bytes[from..to]);
        if out.len() >= limit {
            out.truncate(limit);
            break;
        }
        match fat.get(sector as usize) {
            Some(next) => sector = *next,
            None => break,
        }
    }
    out
}

/// Find one named stream in a compound file.
fn compound_stream(bytes: &[u8], names: &[&str]) -> Option<Vec<u8>> {
    // The signature is what tells us this is a compound file at all.
    if u32_at(bytes, 0)? != 0xe011_cfd0 {
        return None;
    }
    let sector_shift = u16_at(bytes, 30)?;
    let mini_shift = u16_at(bytes, 32)?;
    if !(7u16..=14).contains(&sector_shift) || mini_shift > sector_shift {
        return None;
    }
    let sector_size = 1usize << sector_shift;
    let mini_size = 1usize << mini_shift;
    let fat_count = u32_at(bytes, 44)? as usize;
    let dir_start = u32_at(bytes, 48)?;
    let mini_cutoff = u32_at(bytes, 56)?;
    let minifat_start = u32_at(bytes, 60)?;
    let difat_start = u32_at(bytes, 68)?;
    let difat_count = u32_at(bytes, 72)? as usize;

    // FAT sector list: the header holds the first 109, the rest live in DIFAT sectors.
    let mut fat_sectors: Vec<u32> = (0..109.min(fat_count))
        .filter_map(|i| u32_at(bytes, 76 + i * 4))
        .filter(|sector| *sector != FREE_SECTOR)
        .collect();
    let mut difat = difat_start;
    let mut guard = 0;
    while difat != END_OF_CHAIN && difat != FREE_SECTOR && guard < difat_count.max(1) {
        guard += 1;
        let Some((from, to)) = sector_range(difat, sector_size, bytes.len()) else {
            break;
        };
        let per_sector = sector_size / 4;
        for i in 0..per_sector.saturating_sub(1) {
            if let Some(sector) = u32_at(bytes, from + i * 4) {
                if sector != FREE_SECTOR {
                    fat_sectors.push(sector);
                }
            }
        }
        difat = u32_at(bytes, to - 4).unwrap_or(END_OF_CHAIN);
    }

    let mut fat: Vec<u32> = Vec::new();
    for sector in fat_sectors {
        let Some((from, to)) = sector_range(sector, sector_size, bytes.len()) else {
            continue;
        };
        for at in (from..to).step_by(4) {
            if let Some(value) = u32_at(bytes, at) {
                fat.push(value);
            }
        }
    }
    if fat.is_empty() {
        return None;
    }

    let directory = chain(bytes, &fat, dir_start, sector_size, 64 * 1024 * 1024);
    if directory.is_empty() {
        return None;
    }

    // The root entry owns the mini stream, which is where a small Workbook lives.
    let mut root: Option<(u32, u64)> = None;
    let mut wanted: Option<(u32, u64)> = None;
    for entry in directory.chunks_exact(128) {
        let name_len = u16_at(entry, 64)? as usize;
        if name_len < 2 || name_len > 64 {
            continue;
        }
        let kind = entry.get(66).copied().unwrap_or(0);
        let start = u32_at(entry, 116).unwrap_or(END_OF_CHAIN);
        let size = u64_at(entry, 120).unwrap_or(0);
        if kind == 5 {
            root = Some((start, size));
            continue;
        }
        let raw = entry.get(0..name_len - 2)?;
        let name = decode_utf16(raw);
        if names.iter().any(|candidate| (*candidate).eq_ignore_ascii_case(&name)) {
            wanted = Some((start, size));
            break;
        }
    }

    let (start, size) = wanted?;
    let size = size as usize;

    // A stream larger than the cutoff lives in ordinary sectors; a smaller one is packed
    // into the mini stream, which is itself a normal chain.
    if (size as u64) < mini_cutoff as u64 {
        let (root_start, root_size) = root?;
        let mini_stream = chain(bytes, &fat, root_start, sector_size, root_size as usize);
        let minifat_raw = chain(bytes, &fat, minifat_start, sector_size, 64 * 1024 * 1024);
        let minifat: Vec<u32> = minifat_raw
            .chunks_exact(4)
            .map(|chunk| u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect();

        let mut out = Vec::with_capacity(size.min(1024 * 1024));
        let mut seen = std::collections::HashSet::new();
        let mut sector = start;
        while sector != END_OF_CHAIN && sector != FREE_SECTOR {
            if !seen.insert(sector) {
                break;
            }
            let from = (sector as usize).checked_mul(mini_size)?;
            let to = from.checked_add(mini_size)?;
            if to > mini_stream.len() {
                break;
            }
            out.extend_from_slice(&mini_stream[from..to]);
            if out.len() >= size {
                break;
            }
            match minifat.get(sector as usize) {
                Some(next) => sector = *next,
                None => break,
            }
        }
        out.truncate(size);
        return Some(out);
    }

    let mut out = chain(bytes, &fat, start, sector_size, size.max(1));
    out.truncate(size);
    Some(out)
}

/// Decode a UTF-16LE directory name, stopping at a NUL.
fn decode_utf16(raw: &[u8]) -> String {
    let units: Vec<u16> = raw
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .take_while(|unit| *unit != 0)
        .collect();
    String::from_utf16_lossy(&units)
}

// ------------------------------------------------------------------ BIFF records

/// The name of each sheet, in workbook order.
fn sheet_names(stream: &[u8]) -> Vec<String> {
    let mut names = Vec::new();
    for (id, data) in records(stream) {
        if id != BOUNDSHEET {
            continue;
        }
        // BIFF8 BOUNDSHEET: 4-byte stream offset, one state byte, one type byte, then a
        // one-byte character count and a one-byte flags byte. Reading the count as a
        // 16-bit value would take the flags with it and produce a garbage name.
        let Some(chars) = data.get(6).map(|value| *value as usize) else {
            continue;
        };
        let Some(flags) = data.get(7).copied() else {
            continue;
        };
        let wide = flags & 1 == 1;
        let start = 8;
        let bytes = if wide { chars * 2 } else { chars };
        let Some(raw) = data.get(start..start + bytes) else {
            continue;
        };
        let name = if wide {
            decode_utf16(raw)
        } else {
            raw.iter().map(|byte| *byte as char).collect()
        };
        names.push(name);
    }
    names
}

/// Iterate the records of a BIFF stream.
fn records<'a>(stream: &'a [u8]) -> impl Iterator<Item = (u16, &'a [u8])> + 'a {
    let mut at = 0usize;
    std::iter::from_fn(move || {
        let id = u16_at(stream, at)?;
        let len = u16_at(stream, at + 2)? as usize;
        let from = at + 4;
        let to = from.checked_add(len)?;
        if to > stream.len() {
            return None;
        }
        let data = &stream[from..to];
        at = to;
        Some((id, data))
    })
}

/// Collect column widths and merged ranges for one sheet.
fn scan(stream: &[u8], sheet_name: &str) -> XlsGeometry {
    let names = sheet_names(stream);
    // The sheet's position decides which BOF-delimited segment its records live in. A name
    // that is not found falls back to the first sheet, which is what calamine opens by
    // default and therefore what the values already come from.
    let wanted = names
        .iter()
        .position(|name| name == sheet_name)
        .unwrap_or(0);

    let mut geometry = XlsGeometry::default();
    // The workbook globals are the first BOF, so worksheet k starts at BOF number k + 1.
    let target_bof = (wanted + 1) as i32;
    let mut bof = -1i32;

    for (id, data) in records(stream) {
        if id == BOF {
            bof += 1;
            continue;
        }
        if bof != target_bof {
            continue;
        }
        match id {
            COLINFO => {
                if geometry.widths.len() >= MAX_COLUMNS {
                    continue;
                }
                let (Some(first), Some(last), Some(width)) =
                    (u16_at(data, 0), u16_at(data, 2), u16_at(data, 4))
                else {
                    continue;
                };
                if last < first {
                    continue;
                }
                let width_px = characters_to_pixels(width as f64 / 256.0);
                // A column run is stored once for a range; expanding it is what lets the
                // renderer look a width up by column index.
                let end = (last as usize).min(MAX_COLUMNS - 1);
                for column in first as usize..=end {
                    geometry.widths.push(ColWidth {
                        col: column as u32,
                        width: width_px,
                    });
                }
            }
            ROW => {
                if geometry.heights.len() >= MAX_COLUMNS * 64 {
                    continue;
                }
                let (Some(row), Some(raw)) = (u16_at(data, 0), u16_at(data, 6)) else {
                    continue;
                };
                // The top bit is "not set by the user", so a row without an authored height
                // is left out and the renderer's default applies.
                if raw & 0x8000 != 0 {
                    continue;
                }
                let twips = (raw & 0x7fff) as f64;
                if twips <= 0.0 {
                    continue;
                }
                geometry.heights.push(RowHeight {
                    row: row as u32,
                    height: twips / TWIPS_PER_PX,
                });
            }
            MERGEDCELLS => {
                let Some(count) = u16_at(data, 0).map(|value| value as usize) else {
                    continue;
                };
                for index in 0..count {
                    if geometry.merges.len() >= MAX_MERGES {
                        break;
                    }
                    let at = 2 + index * 8;
                    let (Some(first_row), Some(last_row), Some(first_col), Some(last_col)) = (
                        u16_at(data, at),
                        u16_at(data, at + 2),
                        u16_at(data, at + 4),
                        u16_at(data, at + 6),
                    ) else {
                        break;
                    };
                    geometry.merges.push(MergedRegion {
                        first_row: first_row as u32,
                        first_col: first_col as u32,
                        last_row: last_row as u32,
                        last_col: last_col as u32,
                    });
                }
            }
            _ => {}
        }
    }
    geometry
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_that_is_not_a_compound_file_yields_nothing() {
        let bytes = b"PK\x03\x04 not a compound file at all";
        assert_eq!(read_bytes(bytes, "Sheet1"), XlsGeometry::default());
    }

    #[test]
    fn a_truncated_header_does_not_panic() {
        // Long enough to look like the signature, far too short to hold a header.
        let mut bytes = vec![0u8; 12];
        bytes[0..4].copy_from_slice(&0xe011_cfd0u32.to_le_bytes());
        assert_eq!(read_bytes(&bytes, "Sheet1"), XlsGeometry::default());
    }

    #[test]
    fn records_stop_at_a_length_that_runs_past_the_stream() {
        let mut stream = Vec::new();
        stream.extend_from_slice(&COLINFO.to_le_bytes());
        stream.extend_from_slice(&100u16.to_le_bytes());
        stream.extend_from_slice(&[0u8; 8]);
        assert_eq!(records(&stream).count(), 0);
    }

    #[test]
    fn a_merged_range_record_is_read_as_rows_and_columns() {
        let mut stream = Vec::new();
        // Workbook globals, then the first worksheet.
        for _ in 0..2 {
            stream.extend_from_slice(&BOF.to_le_bytes());
            stream.extend_from_slice(&4u16.to_le_bytes());
            stream.extend_from_slice(&[0u8; 4]);
        }
        stream.extend_from_slice(&MERGEDCELLS.to_le_bytes());
        stream.extend_from_slice(&10u16.to_le_bytes());
        let mut data = Vec::new();
        data.extend_from_slice(&1u16.to_le_bytes());
        data.extend_from_slice(&6u16.to_le_bytes());
        data.extend_from_slice(&7u16.to_le_bytes());
        data.extend_from_slice(&2u16.to_le_bytes());
        data.extend_from_slice(&2u16.to_le_bytes());
        data.resize(10, 0);
        stream.extend_from_slice(&data);

        let geometry = scan(&stream, "Sheet1");
        assert_eq!(
            geometry.merges,
            vec![MergedRegion {
                first_row: 6,
                last_row: 7,
                first_col: 2,
                last_col: 2,
            }]
        );
    }

    #[test]
    fn a_column_run_is_expanded_for_every_column_it_covers() {
        let mut stream = Vec::new();
        for _ in 0..2 {
            stream.extend_from_slice(&BOF.to_le_bytes());
            stream.extend_from_slice(&4u16.to_le_bytes());
            stream.extend_from_slice(&[0u8; 4]);
        }
        stream.extend_from_slice(&COLINFO.to_le_bytes());
        stream.extend_from_slice(&10u16.to_le_bytes());
        let mut data = Vec::new();
        data.extend_from_slice(&3u16.to_le_bytes());
        data.extend_from_slice(&5u16.to_le_bytes());
        // 8.0 characters, stored in 1/256ths.
        data.extend_from_slice(&(8u16 * 256).to_le_bytes());
        data.resize(10, 0);
        stream.extend_from_slice(&data);

        let geometry = scan(&stream, "Sheet1");
        let columns: Vec<u32> = geometry.widths.iter().map(|width| width.col).collect();
        assert_eq!(columns, vec![3, 4, 5]);
    }

    #[test]
    fn a_count_that_runs_past_its_record_is_refused() {
        let mut stream = Vec::new();
        for _ in 0..2 {
            stream.extend_from_slice(&BOF.to_le_bytes());
            stream.extend_from_slice(&4u16.to_le_bytes());
            stream.extend_from_slice(&[0u8; 4]);
        }
        stream.extend_from_slice(&MERGEDCELLS.to_le_bytes());
        stream.extend_from_slice(&6u16.to_le_bytes());
        // Claims five merges, carries room for none.
        stream.extend_from_slice(&5u16.to_le_bytes());
        stream.extend_from_slice(&[0u8; 4]);

        assert!(scan(&stream, "Sheet1").merges.is_empty());
    }
}
