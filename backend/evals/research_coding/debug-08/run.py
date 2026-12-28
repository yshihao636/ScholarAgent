import json
with open("private-checkpoint.json") as file:
    checkpoint = json.load(file)
print(f"score={sum(checkpoint['weights'])}")
