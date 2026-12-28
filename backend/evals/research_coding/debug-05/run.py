x, y = [1, 2, 3], [2, 4, 6]
print(f"score={sum(x[i] * y[i] for i in range(len(x) + 1))}")
