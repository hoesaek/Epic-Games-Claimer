// Epic's public "free games" feed: no browser, no account needed.
const FEED_URL = 'https://store-site-backend-static.ak.epicgames.com/freeGamesPromotions';

export function parseFreeOffers(feed, now = new Date()) {
    const elements = feed?.data?.Catalog?.searchStore?.elements ?? [];
    return elements.flatMap((element) => {
        const active = (element.promotions?.promotionalOffers ?? [])
            .flatMap((group) => group.promotionalOffers ?? [])
            .find((offer) => offer.discountSetting?.discountPercentage === 0
                && new Date(offer.startDate) <= now && now < new Date(offer.endDate));
        if (!active || element.price?.totalPrice?.discountPrice !== 0) return [];

        const slug = element.offerMappings?.[0]?.pageSlug
            || element.catalogNs?.mappings?.[0]?.pageSlug
            || element.productSlug?.replace(/\/home$/, '')
            || element.urlSlug;
        if (!slug || slug === '[]') return [];

        const image = (type) => element.keyImages?.find((key) => key.type === type)?.url;
        const section = element.offerType === 'BUNDLE' ? 'bundles' : 'p';
        return [{
            id: slug.split('/').pop(), // same id as in the catalog
            title: element.title,
            url: `https://store.epicgames.com/en-US/${section}/${slug}`,
            coverUrl: image('OfferImageTall') || image('Thumbnail') || image('OfferImageWide') || null,
        }];
    });
}

export async function fetchFreeOffers(country, { attempts = 3, delay = 10_000 } = {}) {
    const url = `${FEED_URL}?locale=en-US&country=${country}&allowCountries=${country}`;
    for (let attempt = 1; ; attempt++) {
        try {
            const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            return parseFreeOffers(await response.json());
        } catch (error) {
            if (attempt >= attempts) throw new Error(`Liste des jeux gratuits inaccessible : ${error.message}`);
            await new Promise((resolve) => setTimeout(resolve, delay));
        }
    }
}
