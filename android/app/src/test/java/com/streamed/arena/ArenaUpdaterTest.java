package com.streamed.arena;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public class ArenaUpdaterTest {
    @Test
    public void acceptsOnlyNewerReleases() {
        assertTrue(ArenaUpdater.isNewerVersion("v1.8.7", "1.8.6"));
        assertTrue(ArenaUpdater.isNewerVersion("v1.9.0", "1.8.7"));
        assertTrue(ArenaUpdater.isNewerVersion("v2.0.0", "1.8.7"));
        assertFalse(ArenaUpdater.isNewerVersion("v1.8.7", "1.8.7"));
        assertFalse(ArenaUpdater.isNewerVersion("v1.8.6", "1.8.7"));
    }

    @Test
    public void comparesNumericVersionsRatherThanText() {
        assertTrue(ArenaUpdater.isNewerVersion("v1.8.10", "1.8.9"));
        assertTrue(ArenaUpdater.isNewerVersion("v1.10.0", "1.9.9"));
        assertTrue(ArenaUpdater.isNewerVersion("1.8.7-hotfix", "1.8.6"));
    }

    @Test
    public void incompleteVersionsHaveZeroPatchComponents() {
        assertTrue(ArenaUpdater.isNewerVersion("v1.8.1", "1.8"));
        assertFalse(ArenaUpdater.isNewerVersion("v1.8", "1.8.0"));
        assertFalse(ArenaUpdater.isNewerVersion(null, "1.8.0"));
    }

    @Test
    public void releaseFeedUsesTheNewestEntryAndItsEditTime() {
        String xml = "<feed>"
            + "<entry><id>https://github.com/Braedennn/streamed-arena/releases/tag/v1.8.8</id>"
            + "<updated>2026-12-04T12:30:00Z</updated></entry>"
            + "<entry><id>https://github.com/Braedennn/streamed-arena/releases/tag/v1.8.7</id>"
            + "<updated>2026-12-03T12:00:00Z</updated></entry></feed>";
        assertEquals("v1.8.8@2026-12-04T12:30:00Z", ArenaUpdater.releaseFeedFingerprint(xml));
        assertNull(ArenaUpdater.releaseFeedFingerprint("<feed />"));
    }
}
