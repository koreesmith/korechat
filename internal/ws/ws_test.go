package ws

import (
	"testing"
	"time"
)

func TestSendWithBackpressure_DeliversEverythingInOrder(t *testing.T) {
	sendCh := make(chan string, sendBufSize)
	done := make(chan struct{})
	writerDone := make(chan struct{})

	const total = sendBufSize * 3 // far more than the queue can hold
	recv := make(chan []string)
	go func() {
		var got []string
		for len(got) < total {
			got = append(got, <-sendCh)
			if len(got)%50 == 0 {
				time.Sleep(time.Millisecond) // slow writer
			}
		}
		recv <- got
	}()

	maxLen := 0
	for i := 0; i < total; i++ {
		if !sendWithBackpressure(sendCh, done, writerDone, string(rune('a'+i%26))) {
			t.Fatalf("send %d aborted unexpectedly", i)
		}
		if n := len(sendCh); n > maxLen {
			maxLen = n
		}
	}
	got := <-recv

	if len(got) != total {
		t.Fatalf("delivered %d lines, want %d (lines were dropped)", len(got), total)
	}
	for i, l := range got {
		if l != string(rune('a'+i%26)) {
			t.Fatalf("line %d out of order: %q", i, l)
		}
	}
	if maxLen > replayHighWater {
		t.Fatalf("queue reached %d, want headroom for live lines (high water %d)", maxLen, replayHighWater)
	}
}

func TestSendWithBackpressure_AbortsWhenWriterGone(t *testing.T) {
	sendCh := make(chan string, sendBufSize)
	done := make(chan struct{})
	writerDone := make(chan struct{})
	for i := 0; i < replayHighWater; i++ {
		sendCh <- "x" // queue at high water, nobody draining
	}

	res := make(chan bool, 1)
	go func() { res <- sendWithBackpressure(sendCh, done, writerDone, "y") }()

	select {
	case <-res:
		t.Fatal("returned before the writer exited")
	case <-time.After(20 * time.Millisecond):
	}
	close(writerDone)
	select {
	case ok := <-res:
		if ok {
			t.Fatal("reported success after writer exit")
		}
	case <-time.After(time.Second):
		t.Fatal("did not unblock after writer exit")
	}
}

func TestSendWithBackpressure_AbortsWhenSessionDone(t *testing.T) {
	sendCh := make(chan string, sendBufSize)
	done := make(chan struct{})
	writerDone := make(chan struct{})
	for i := 0; i < replayHighWater; i++ {
		sendCh <- "x"
	}
	close(done)
	if sendWithBackpressure(sendCh, done, writerDone, "y") {
		t.Fatal("reported success for a finished session")
	}
}
