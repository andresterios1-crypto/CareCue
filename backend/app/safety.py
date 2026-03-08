CRISIS_KEYWORDS = {
    "overdose",
    "emergency",
    "severe",
    "chest pain",
    "can\'t breathe",
    "cant breathe",
    "suicidal",
    "passed out",
}

SAFETY_MESSAGE = (
    "This may be urgent. Please contact emergency services (911 in the U.S.) or "
    "seek immediate medical care now."
)


def detect_crisis(text: str) -> bool:
    lowered = text.lower()
    return any(keyword in lowered for keyword in CRISIS_KEYWORDS)
