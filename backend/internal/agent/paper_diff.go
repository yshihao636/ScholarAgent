package agent

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

const paperPatchDiffBytes = 4096

type diffLine struct {
	op   byte
	text string
}

// unifiedPaperDiff trims equal ends before computing the LCS. Bound the matrix
// even for a large file of tiny lines. Oversize edits get one replacement block.
func unifiedPaperDiff(path, before, after string) (string, bool) {
	a, b := strings.SplitAfter(before, "\n"), strings.SplitAfter(after, "\n")
	if a[len(a)-1] == "" {
		a = a[:len(a)-1]
	}
	if b[len(b)-1] == "" {
		b = b[:len(b)-1]
	}
	lines := make([]diffLine, 0, len(a)+len(b))
	for len(a) > 0 && len(b) > 0 && a[0] == b[0] {
		lines = append(lines, diffLine{' ', a[0]})
		a, b = a[1:], b[1:]
	}
	end := 0
	for end < len(a) && end < len(b) && a[len(a)-1-end] == b[len(b)-1-end] {
		end++
	}
	tail := a[len(a)-end:]
	a, b = a[:len(a)-end], b[:len(b)-end]
	width := len(b) + 1
	var lcs []int
	if int64(len(a)+1)*int64(width) <= 1<<20 {
		lcs = make([]int, (len(a)+1)*width)
		for i := len(a) - 1; i >= 0; i-- {
			for j := len(b) - 1; j >= 0; j-- {
				k := i*width + j
				if a[i] == b[j] {
					lcs[k] = 1 + lcs[k+width+1]
				} else {
					lcs[k] = max(lcs[k+1], lcs[k+width])
				}
			}
		}
	}
	for i, j := 0, 0; i < len(a) || j < len(b); {
		k := i*width + j
		switch {
		case i < len(a) && j < len(b) && a[i] == b[j]:
			lines = append(lines, diffLine{' ', a[i]})
			i++
			j++
		case i < len(a) && (j == len(b) || lcs == nil || lcs[k+width] >= lcs[k+1]):
			lines = append(lines, diffLine{'-', a[i]})
			i++
		default:
			lines = append(lines, diffLine{'+', b[j]})
			j++
		}
	}
	for _, line := range tail {
		lines = append(lines, diffLine{' ', line})
	}

	const context = 3
	var out strings.Builder
	fmt.Fprintf(&out, "--- a/%s\n+++ b/%s\n", path, path)
	old, next := 1, 1
	for i := 0; i < len(lines); {
		if lines[i].op == ' ' {
			old++
			next++
			i++
			continue
		}
		start, stop := max(0, i-context), i+1
		for j := i + 1; j < len(lines) && j <= stop+2*context; j++ {
			if lines[j].op != ' ' {
				stop = j + 1
			}
		}
		stop = min(stop+context, len(lines))
		oldStart, newStart := old-(i-start), next-(i-start)
		old, next = oldStart, newStart
		for _, line := range lines[start:stop] {
			if line.op != '+' {
				old++
			}
			if line.op != '-' {
				next++
			}
		}
		oldCount, newCount := old-oldStart, next-newStart
		if oldCount == 0 {
			oldStart--
		}
		if newCount == 0 {
			newStart--
		}
		fmt.Fprintf(&out, "@@ -%d,%d +%d,%d @@\n", oldStart, oldCount, newStart, newCount)
		for _, line := range lines[start:stop] {
			out.WriteByte(line.op)
			out.WriteString(line.text)
			if !strings.HasSuffix(line.text, "\n") {
				out.WriteString("\n\\ No newline at end of file\n")
			}
			if out.Len() > paperPatchDiffBytes {
				text := out.String()
				limit := paperPatchDiffBytes
				for limit > 0 && !utf8.RuneStart(text[limit]) {
					limit--
				}
				return text[:limit], true
			}
		}
		i = stop
	}
	return out.String(), false
}
