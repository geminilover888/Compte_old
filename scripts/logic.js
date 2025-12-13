function calculateNextInterval(link, globalConfig, sessionMetadata) {
    // 1. Determine Base Delay Range
    // If we have messages left to send in this "turn" (Burst Mode), use short typing delays.
    // Otherwise, use the standard global interval (Inter-burst Mode).
    if (messagesRemaining > 0) {
        minDelay = 2000; // 2 seconds
        maxDelay = 5000; // 5 seconds
    } else {
        minDelay = globalConfig.minMessageInterval;
        maxDelay = globalConfig.maxMessageInterval;
    }

    // 2. Calculate Random Base Delay
    baseDelay = Random(minDelay, maxDelay);

    // 3. Apply Activity Distribution Logic
    if (sessionMetadata.activityDistribution) {
        currentWindow = getActiveWindow(Now + baseDelay);

        if (currentWindow) {
            // Inside a valid activity window
            activityMultiplier = currentWindow.intensity;
        } else {
            // OUTSIDE any active window
            // Stop completely until the next window starts
            nextWindowStart = getNextWindowStartTime();
            return ScheduleAt(nextWindowStart);
        }
    } else {
        // No distribution configured, default to 1.0
        activityMultiplier = 1.0;
    }

    // 4. Calculate Final Multiplier
    // Combine link strength and activity intensity
    combinedMultiplier = link.interactionStrength * activityMultiplier;

    // Safety: Prevent division by zero or extremely small numbers
    finalMultiplier = Max(0.1, combinedMultiplier);

    // 5. Calculate Final Interval
    adjustedDelay = Floor(baseDelay / finalMultiplier);

    return ScheduleAt(Now + adjustedDelay);
}