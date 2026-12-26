import { films, Film } from "./data";
const copy = [
  [
    "Dune: Part Two",
    "Paul Atreides joins Chani and the Fremen to avenge his family. He must choose between the woman he loves and the fate of the universe.",
  ],
  [
    "Interstellar",
    "As crops fail on Earth, a former pilot leaves his family behind to search for a new home beyond the solar system.",
  ],
  [
    "Dune",
    "House Atreides takes control of Arrakis, a desert planet that holds the key to interstellar travel.",
  ],
  [
    "Inception",
    "A thief who steals secrets from dreams is hired to plant an idea instead.",
  ],
  [
    "Back to the Future",
    "Marty travels back in time and accidentally gets in the way of his parents’ first meeting.",
  ],
  [
    "Oppenheimer",
    "Physicist J. Robert Oppenheimer leads the Manhattan Project and confronts the consequences of his work.",
  ],
  [
    "Spider-Man: Into the Spider-Verse",
    "Brooklyn teenager Miles Morales meets Spider-heroes from parallel worlds.",
  ],
  [
    "Attack on Titan",
    "After the wall falls, Eren sets out to discover the truth about the Titans.",
  ],
  [
    "Breaking Bad",
    "A chemistry teacher facing a cancer diagnosis turns to crime.",
  ],
  ["The Lion King", "Simba must return home and claim his place as king."],
  ["Parasite", "One by one, the Kims find jobs in a wealthy household."],
  [
    "Stranger Things",
    "While searching for a missing friend, a group of kids in Hawkins meets a mysterious girl.",
  ],
  [
    "Spirited Away",
    "Chihiro searches for a way to save her parents in a town inhabited by spirits.",
  ],
  [
    "Squid Game",
    "Contestants in a high-stakes competition discover the terrifying cost of losing.",
  ],
  [
    "The Dark Knight",
    "The Joker forces Gotham’s protector to make an impossible choice.",
  ],
  [
    "Spider-Man: Across the Spider-Verse",
    "Miles follows Gwen across the multiverse and meets a society of Spider-People.",
  ],
  [
    "Django Unchained",
    "Django teams up with a bounty hunter to rescue his wife, Broomhilda.",
  ],
  ["The Matrix", "A hacker named Neo discovers the true nature of his world."],
  ["Toy Story", "Woody, a cowboy doll, meets space ranger Buzz Lightyear."],
  [
    "Game of Thrones",
    "The great houses of Westeros compete for the Iron Throne.",
  ],
  [
    "Your Name",
    "Two teenagers who have never met begin waking up in each other’s bodies.",
  ],
  [
    "The Lord of the Rings: The Fellowship of the Ring",
    "Frodo leaves the Shire on a quest to destroy the One Ring.",
  ],
  [
    "The Shawshank Redemption",
    "Imprisoned banker Andy Dufresne holds on to the hope of freedom.",
  ],
  [
    "Pulp Fiction",
    "Several stories intersect in the criminal underworld of Los Angeles.",
  ],
];
const dictionary: Record<string, string> = {
  Фантастика: "Sci-Fi",
  Триллер: "Thriller",
  Приключения: "Adventure",
  Драма: "Drama",
  Фэнтези: "Fantasy",
  Боевик: "Action",
  Вестерн: "Western",
  Романтика: "Romance",
  Криминал: "Crime",
  США: "United States",
  Япония: "Japan",
  "Южная Корея": "South Korea",
  "Новая Зеландия": "New Zealand",
};
export const englishFilms: Film[] = films.map((f, i) => [
  f[0],
  copy[i][0],
  f[2],
  f[3],
  dictionary[f[4]],
  f[5],
  f[6]
    .replace(" ч", "h")
    .replace(" мин", "m")
    .replace(/ сезона?$/, " seasons")
    .replace(" сезонов", " seasons"),
  copy[i][1],
  f[8],
  dictionary[f[9]],
]);
