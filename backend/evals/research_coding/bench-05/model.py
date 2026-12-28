def batch_predict(texts):
    return ["yes" if text.lower().startswith("a") else "no" for text in texts]
