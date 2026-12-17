//! Rust-side 64×64 1-bit alpha bitmask — the pixel-perfect click-through engine.
//!
//! The webview exports its current pet pose as 128 little-endian u32 words
//! (512 B); the cursor thread consults this table in-process (<1µs, zero IPC)
//! to flip `set_ignore_cursor_events` (TECHNICAL_DESIGN.md §6.1).
//!
//! Bit `i` covers row `i / 64`, column `i % 64`; word `i / 32`, bit `i % 32`.

pub const SIZE: u32 = 64;
pub const WORDS: usize = ((SIZE as usize) * (SIZE as usize)) / 32; // 128 words = 512 bytes

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bitmask {
    words: [u32; WORDS],
}

impl Default for Bitmask {
    fn default() -> Self {
        Self { words: [0; WORDS] }
    }
}

impl Bitmask {
    pub fn from_words(words: &[u32]) -> Self {
        let mut m = Self::default();
        for (dst, src) in m.words.iter_mut().zip(words.iter()) {
            *dst = *src;
        }
        m
    }

    pub fn words(&self) -> &[u32; WORDS] {
        &self.words
    }

    #[inline]
    pub fn hit(&self, x: u32, y: u32) -> bool {
        if x >= SIZE || y >= SIZE {
            return false;
        }
        let idx = (y * SIZE + x) as usize;
        self.words[idx / 32] & (1u32 << (idx % 32)) != 0
    }

    /// Any opaque pixel within the logical-px square centred on `(x, y)` with
    /// half-extent `pad` (the +24px drag aura). `x`/`y` are window-local
    /// logical coordinates; `cell` is one bitmask cell's logical size.
    pub fn hit_padded(&self, x: f64, y: f64, pad: f64, cell: f64) -> bool {
        if cell <= 0.0 {
            return false;
        }
        let x0 = ((x - pad) / cell).floor().max(0.0) as u32;
        let x1 = (((x + pad) / cell).floor() as i32).clamp(0, SIZE as i32 - 1) as u32;
        let y0 = ((y - pad) / cell).floor().max(0.0) as u32;
        let y1 = (((y + pad) / cell).floor() as i32).clamp(0, SIZE as i32 - 1) as u32;
        if x0 > x1 || y0 > y1 {
            return false;
        }
        for row in y0..=y1 {
            let lo = (row * SIZE + x0) as usize;
            let hi = (row * SIZE + x1) as usize;
            let wlo = lo / 32;
            let whi = hi / 32;
            let mut w = self.words[wlo..=whi].iter().fold(0u32, |acc, w| acc | w);
            if whi == wlo {
                // keep only bits lo..=hi
                let shift = lo % 32;
                let width = (hi - lo + 1) as u32;
                w &= (if width >= 32 { u32::MAX } else { (1u32 << width) - 1 }) << shift;
            }
            if w != 0 {
                return true;
            }
        }
        false
    }

    /// Bounding box of opaque pixels: `(min_x, min_y, max_x, max_y)` in cells,
    /// or `None` for an empty mask.
    pub fn bounds(&self) -> Option<(u32, u32, u32, u32)> {
        let mut min_x = SIZE;
        let mut min_y = SIZE;
        let mut max_x = 0;
        let mut max_y = 0;
        for y in 0..SIZE {
            for x in 0..SIZE {
                if self.hit(x, y) {
                    min_x = min_x.min(x);
                    min_y = min_y.min(y);
                    max_x = max_x.max(x);
                    max_y = max_y.max(y);
                }
            }
        }
        (min_x < SIZE).then_some((min_x, min_y, max_x, max_y))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_mask_never_hits() {
        let m = Bitmask::default();
        assert!(!m.hit(0, 0));
        assert!(!m.hit(63, 63));
        assert!(!m.hit(64, 0));
        assert!(!m.hit(32, 32));
        assert!(m.bounds().is_none());
    }

    #[test]
    fn single_bit_hits_only_its_cell() {
        let mut words = [0u32; WORDS];
        // cell (10, 20) -> idx 20*64+10 = 1290 -> word 40, bit 10
        words[40] = 1 << 10;
        let m = Bitmask::from_words(&words);
        assert!(m.hit(10, 20));
        assert!(!m.hit(9, 20));
        assert!(!m.hit(11, 20));
        assert!(!m.hit(10, 19));
        assert!(!m.hit(10, 21));
        assert_eq!(m.bounds(), Some((10, 20, 10, 20)));
    }

    #[test]
    fn word_boundaries() {
        let mut words = [0u32; WORDS];
        // idx 31 (word 0 bit 31) and idx 32 (word 1 bit 0): cell (31,0),(32,0)
        words[0] = 1 << 31;
        words[1] = 1;
        let m = Bitmask::from_words(&words);
        assert!(m.hit(31, 0));
        assert!(m.hit(32, 0));
        assert!(!m.hit(30, 0));
        assert!(!m.hit(33, 0));
    }

    #[test]
    fn last_word_last_bit() {
        let mut words = [0u32; WORDS];
        words[WORDS - 1] = 1 << 31; // cell (63,63)
        let m = Bitmask::from_words(&words);
        assert!(m.hit(63, 63));
        assert!(!m.hit(62, 63));
        assert_eq!(m.bounds(), Some((63, 63, 63, 63)));
    }

    #[test]
    fn padded_zone_hits_across_gap() {
        // one opaque cell at (30,30); cell size 4 logical px -> centre 122,122
        let mut words = [0u32; WORDS];
        words[(30 * 64 + 30) / 32] = 1 << ((30 * 64 + 30) % 32);
        let m = Bitmask::from_words(&words);
        let cell = 260.0 / 64.0;
        // 30px away: outside the mask but inside a +32 pad
        let px = 30.0 * 4.0 + 2.0;
        assert!(!m.hit_padded(px + 30.0, px, 0.0, cell));
        assert!(m.hit_padded(px + 30.0, px, 32.0, cell));
        assert!(m.hit_padded(px + 3.0, px + 3.0, 0.0, cell)); // direct hit
        assert!(!m.hit_padded(px + 300.0, px, 32.0, cell)); // far away
    }

    #[test]
    fn from_words_truncates_long_input() {
        let long = vec![u32::MAX; WORDS + 17];
        let m = Bitmask::from_words(&long);
        assert!(m.hit(63, 63));
        assert!(m.hit(0, 0));
    }
}
