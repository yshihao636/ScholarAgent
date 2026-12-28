class Labeler:
    def predict(self, text):
        return "yes" if int(text) % 2 == 0 else "no"
