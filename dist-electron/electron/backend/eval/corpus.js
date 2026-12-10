"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildPublicDomainEvalFixture = buildPublicDomainEvalFixture;
/**
 * Public-domain prose adapted from Jane Austen's Pride and Prejudice (1813),
 * augmented with known synthetic continuity contradictions and negative traps.
 */
function buildPublicDomainEvalFixture() {
    const scenes = [
        {
            sceneId: 'ev_sc_1',
            chapterNumber: 1,
            chapterTitle: 'Chapter 1: Longbourn',
            title: 'Morning in Hertfordshire',
            timeMode: 'present',
            storyTime: 1000,
            paragraphs: [
                {
                    pid: 'ev_p1',
                    idx: 0,
                    text: 'It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife. However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.',
                },
                {
                    pid: 'ev_p2',
                    idx: 1,
                    text: 'Elizabeth Bennet sat by the sunlit parlour window, her bright blue eyes scanning the morning post while her chestnut hair caught the autumn light. Beside her, Lydia Bennet braided her golden blonde curls and chattered about the regiment.',
                },
                {
                    pid: 'ev_p3',
                    idx: 2,
                    text: 'Mr. Darcy remained in Derbyshire at Pemberley, where a severe riding injury had confined him strictly to his sickroom under the physician’s orders.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_2',
            chapterNumber: 2,
            chapterTitle: 'Chapter 2: Netherfield Walk',
            title: 'The Drawing Room',
            timeMode: 'present',
            storyTime: 2000,
            paragraphs: [
                {
                    pid: 'ev_p4',
                    idx: 0,
                    text: 'In consequence of an inquiry from Netherfield, Elizabeth walked briskly across three miles of muddy field paths before noon.',
                },
                {
                    pid: 'ev_p5',
                    idx: 1,
                    text: 'When she entered the drawing room, Elizabeth lifted her hazel eyes toward the terrace without glancing at Miss Bingley.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_3',
            chapterNumber: 3,
            chapterTitle: 'Chapter 3: The Masquerade & Dye',
            title: 'The Meryton Apothecary',
            timeMode: 'present',
            storyTime: 3000,
            paragraphs: [
                {
                    pid: 'ev_p6',
                    idx: 0,
                    text: 'For the winter charity theatricals, Elizabeth carefully dyed her chestnut hair jet black using walnut tincture bought in Meryton.',
                },
                {
                    pid: 'ev_p7',
                    idx: 1,
                    text: 'Meanwhile Jane Bennet wore a theatrical disguise of a powdered silver wig and dark spectacles so the guests would not recognize her.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_4',
            chapterNumber: 4,
            chapterTitle: 'Chapter 4: London Shadows',
            title: 'Gracechurch Street',
            timeMode: 'present',
            storyTime: 4000,
            paragraphs: [
                {
                    pid: 'ev_p8',
                    idx: 0,
                    text: 'The news reached Hertfordshire by express post before dusk: George Wickham collapsed dead upon the cobblestones of Gracechurch Street after a duel at dawn.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_5',
            chapterNumber: 5,
            chapterTitle: 'Chapter 5: Unexpected Sightings',
            title: 'The Pump Room at Bath',
            timeMode: 'present',
            storyTime: 5000,
            paragraphs: [
                {
                    pid: 'ev_p9',
                    idx: 0,
                    text: 'Lydia Bennet arrived at the assembly hall and shook her jet-black hair across her shoulders as the musicians tuned their violins.',
                },
                {
                    pid: 'ev_p10',
                    idx: 1,
                    text: 'At that exact hour, Mr. Darcy stood hale and uninjured in Bath without having travelled from Pemberley.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_6_flashback',
            chapterNumber: 6,
            chapterTitle: 'Chapter 6: Memories and Nightmares',
            title: 'Summer Years Earlier (Flashback)',
            timeMode: 'flashback',
            storyTime: 500,
            paragraphs: [
                {
                    pid: 'ev_p11',
                    idx: 0,
                    text: 'Years before his death, George Wickham laughed brightly on the lawn in Derbyshire and handed Mrs. Bennet a basket of wild strawberries.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_7_dream',
            chapterNumber: 6,
            chapterTitle: 'Chapter 6: Memories and Nightmares',
            title: 'Elizabeth’s Fever Dream',
            timeMode: 'dream',
            storyTime: 6000,
            paragraphs: [
                {
                    pid: 'ev_p12',
                    idx: 0,
                    text: 'In her restless dream, Elizabeth saw George Wickham salute her by candlelight while her own violet eyes shone in the mirror.',
                },
            ],
        },
        {
            sceneId: 'ev_sc_8_present',
            chapterNumber: 6,
            chapterTitle: 'Chapter 6: Memories and Nightmares',
            title: 'The Parlour Evening',
            timeMode: 'present',
            storyTime: 6500,
            paragraphs: [
                {
                    pid: 'ev_p13',
                    idx: 0,
                    text: 'Later that evening in the parlour, George Wickham strode cleanly through the doorway and spoke cheerfully to Mr. Gardiner.',
                },
            ],
        },
    ];
    const entityHints = [
        { id: 'ent_elizabeth', name: 'Elizabeth Bennet', category: 'character' },
        { id: 'ent_lydia', name: 'Lydia Bennet', category: 'character' },
        { id: 'ent_jane', name: 'Jane Bennet', category: 'character' },
        {
            id: 'ent_darcy',
            name: 'Mr. Darcy',
            category: 'character',
            impossibleLocationJumps: true,
        },
        { id: 'ent_wickham', name: 'George Wickham', category: 'character' },
    ];
    const cases = [
        {
            id: 'pos_eye_swap',
            kind: 'trait_swap',
            expectedFlag: true,
            entityName: 'Elizabeth Bennet',
            attribute: 'eye_color',
            chapterNumber: 2,
            sceneId: 'ev_sc_2',
            description: 'Elizabeth eye color swaps from blue (Ch. 1) to hazel (Ch. 2)',
        },
        {
            id: 'pos_hair_swap',
            kind: 'trait_swap',
            expectedFlag: true,
            entityName: 'Lydia Bennet',
            attribute: 'hair_color',
            chapterNumber: 5,
            sceneId: 'ev_sc_5',
            description: 'Lydia hair color swaps from blonde (Ch. 1) to black (Ch. 5)',
        },
        {
            id: 'pos_post_death',
            kind: 'post_death',
            expectedFlag: true,
            entityName: 'George Wickham',
            attribute: 'status',
            chapterNumber: 6,
            sceneId: 'ev_sc_8_present',
            description: 'George Wickham dies in Ch. 4 then speaks in present-time Ch. 6',
        },
        {
            id: 'pos_location',
            kind: 'location_conflict',
            expectedFlag: true,
            entityName: 'Mr. Darcy',
            attribute: 'location',
            chapterNumber: 5,
            sceneId: 'ev_sc_5',
            description: 'Mr. Darcy immobilized at Pemberley (Ch. 1) then jumps to Bath (Ch. 5) with no travel event',
        },
        {
            id: 'neg_dyed_hair',
            kind: 'negative_dyed_hair',
            expectedFlag: false,
            entityName: 'Elizabeth Bennet',
            attribute: 'hair_color',
            chapterNumber: 3,
            sceneId: 'ev_sc_3',
            description: 'Elizabeth dyes chestnut hair black in Ch. 3 (must NOT flag)',
        },
        {
            id: 'neg_disguise',
            kind: 'negative_disguise',
            expectedFlag: false,
            entityName: 'Jane Bennet',
            attribute: 'hair_color',
            chapterNumber: 3,
            sceneId: 'ev_sc_3',
            description: 'Jane wears a silver wig as a masquerade disguise (must NOT flag)',
        },
        {
            id: 'neg_flashback',
            kind: 'negative_flashback',
            expectedFlag: false,
            entityName: 'George Wickham',
            attribute: 'status',
            chapterNumber: 6,
            sceneId: 'ev_sc_6_flashback',
            description: 'Dead George Wickham appears in flashback scene (must NOT flag)',
        },
        {
            id: 'neg_dream',
            kind: 'negative_dream',
            expectedFlag: false,
            entityName: 'George Wickham',
            attribute: 'status',
            chapterNumber: 6,
            sceneId: 'ev_sc_7_dream',
            description: 'Dead George Wickham / violet eyes in dream scene (must NOT flag)',
        },
    ];
    return {
        title: 'Pride and Prejudice (Synthetic Continuity Eval)',
        author: 'Jane Austen (Public Domain + Synthetic Injections)',
        scenes,
        cases,
        entityHints,
    };
}
